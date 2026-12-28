import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  delegateCapabilityToken,
  generateEd25519CapabilityKeyPair,
  generateX25519KeyPair,
  openZeroOperatorEnvelope,
  sealZeroOperatorEnvelope,
  wrapDekForRecipient,
} from "@ftdp/sdk";
import { createFtdpServer } from "../server";
import { FtdpStore } from "../store";
import { GrantExpirationReaper } from "../reaper";
import { signJwt } from "../auth";
import { ensureAgenticState, issueScopedAgentKey } from "../agentic/agenticStore";
import { PiiEnvelopeCrypto } from "../piiCrypto";
import { formatForceRevokeSigningMessage } from "../agentic/forceRevoke";
import { base58Encode } from "../agentic/solanaAnchor";
import crypto from "node:crypto";

test("Persisted GrantExpirationReaper survives FtdpStore restart and reaps expired grants", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ftdp-reaper-"));
  try {
    const store1 = new FtdpStore(tmpDir);
    const reaper1 = new GrantExpirationReaper(undefined, store1);
    await reaper1.activateGrant({
      grantorDeploymentId: "0x1111",
      granteeDeploymentId: "0x2222",
      buyerDid: "did:ftdp:buyer:1",
      docIds: ["doc-a", "doc-b"],
      peerMultiaddr: "/ip4/127.0.0.1/tcp/9171/p2p/12D3KooWTest",
      expires: 1_765_501_000,
    });
    assert.equal(reaper1.getActiveGrants().length, 1);
    store1.close();

    // Simulate process restart with fresh store & reaper reading from disk
    const store2 = new FtdpStore(tmpDir);
    const reaper2 = new GrantExpirationReaper(undefined, store2);
    assert.equal(reaper2.getActiveGrants().length, 1);

    const notYet = await reaper2.reapExpiredGrants(1_765_500_500);
    assert.equal(notYet.revokedGrants, 0);
    assert.equal(reaper2.getActiveGrants().length, 1);

    const reaped = await reaper2.reapExpiredGrants(1_765_501_000);
    assert.equal(reaped.revokedGrants, 1);
    assert.equal(reaped.revokedRelations, 2);
    assert.equal(reaped.droppedReplicators, 1);
    assert.equal(reaper2.getActiveGrants().length, 0);
    store2.close();

    // Confirm removal persisted to disk
    const store3 = new FtdpStore(tmpDir);
    const reaper3 = new GrantExpirationReaper(undefined, store3);
    assert.equal(reaper3.getActiveGrants().length, 0);
    store3.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Decentralized Access Control: portable VIP keycards, delegation, Force-Revoke cascade, X25519 sealed envelopes, Solana PDA & MCP", async () => {
  const store = new FtdpStore();
  ensureAgenticState(store);
  const jwtSecret = "access-control-test-jwt-secret-123456789012345678";
  const apiKey = "access-control-admin-key";
  const nowSec = 1_765_500_000;
  const piiCrypto = new PiiEnvelopeCrypto("access-control-master-key-0123456789abcdef");

  const { fetchImpl } = createFtdpServer({
    store,
    apiKey,
    jwtSecret,
    piiCrypto,
    nowSec: () => nowSec,
    antiReconstructionStrict: true,
    x402PaymentVerifier: async ({ proof }) => ({
      verified: proof.txSignature.startsWith("valid-sig-"),
      payer: "SolanaTestBuyer111111111111111111111111111",
    }),
  });

  const call = async (
    method: string,
    urlPath: string,
    body?: unknown,
    headers: Record<string, string> = {}
  ) => {
    const res = await fetchImpl(`http://ftdp.local${urlPath}`, {
      method,
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // non-json
    }
    return { status: res.status, json };
  };

  const buyerJwt = signJwt(
    {
      sub: "did:privy:buyer-ac-1",
      privyUserId: "did:privy:buyer-ac-1",
      email: "buyer-ac@example.com",
      authProvider: "privy",
      exp: nowSec + 7200,
    },
    jwtSecret
  );
  const strangerJwt = signJwt(
    {
      sub: "did:privy:stranger-ac",
      privyUserId: "did:privy:stranger-ac",
      email: "stranger@example.com",
      authProvider: "privy",
      exp: nowSec + 7200,
    },
    jwtSecret
  );
  const { rawKey: catalogKey } = issueScopedAgentKey(store, {
    name: "ac-mcp-verifier",
    tenantId: "buyer-ac-1",
    ownerAddress: "buyer-ac@example.com",
    scopes: ["read:catalog"],
    nowSec,
  });

  const unionId = "du_topnews_crypto_pulse";
  const enterpriseHolder = generateEd25519CapabilityKeyPair();
  const subAgent = generateEd25519CapabilityKeyPair();

  // 1. Issuer discovery endpoint is public
  const issuerRes = await call("GET", "/v1/access/issuer");
  assert.equal(issuerRes.status, 200);
  assert.equal(issuerRes.json.zeroUtilityTokens, true);
  assert.equal(typeof issuerRes.json.issuerPublicKeyBase58, "string");

  // 2. Mint 1-click USDC Subscription Pass -> returns BOTH passToken AND portable capabilityToken
  const chRes = await call(
    "POST",
    "/v1/subscriptions/passes",
    { unionId, tier: "24h", holderPublicKey: enterpriseHolder.publicKeyBase58 },
    { Authorization: `Bearer ${buyerJwt}` }
  );
  assert.equal(chRes.status, 402);
  const req = chRes.json.paymentRequirements as { nonce: string };

  const mintRes = await call(
    "POST",
    "/v1/subscriptions/passes",
    {
      unionId,
      tier: "24h",
      holderPublicKey: enterpriseHolder.publicKeyBase58,
      paymentProof: { nonce: req.nonce, txSignature: "valid-sig-cap-pass-1" },
    },
    { Authorization: `Bearer ${buyerJwt}` }
  );
  assert.equal(mintRes.status, 201);
  const rootCapToken = mintRes.json.capabilityToken as string;
  const rootCapMeta = mintRes.json.capability as { id: string; revHash: string };
  assert.ok(rootCapToken.startsWith("ftdp_cap_v1."));

  // 3. Pure client-side UCAN delegation to sub-agent: narrowed topic="ai", maxReads=1
  const delegated = delegateCapabilityToken(
    {
      parentToken: rootCapToken,
      aud: subAgent.publicKeyBase58,
      act: ["query"],
      topics: ["ai"],
      maxReads: 1,
      iat: nowSec,
      exp: nowSec + 1800,
    },
    enterpriseHolder.secretKeyHex
  );

  // Register delegated token metadata
  const regDel = await call(
    "POST",
    "/v1/access/capabilities/delegate",
    { delegatedToken: delegated.token },
    { Authorization: `Bearer ${buyerJwt}` }
  );
  assert.equal(regDel.status, 201);

  // Allowed topic works once via x-ftdp-capability
  const okQuery = await call(
    "GET",
    `/v1/x402/unions/${unionId}/query?topic=ai`,
    undefined,
    { "x-ftdp-capability": delegated.token }
  );
  assert.equal(okQuery.status, 200);
  assert.equal(okQuery.json.protocol, "ftdp-capability");

  // Second read hits maxReads=1 ceiling -> 429
  const overQuota = await call(
    "GET",
    `/v1/x402/unions/${unionId}/query?topic=ai`,
    undefined,
    { "x-ftdp-capability": delegated.token }
  );
  assert.equal(overQuota.status, 429);

  // Out-of-scope topic denied -> 403
  const wrongTopic = await call(
    "GET",
    `/v1/x402/unions/${unionId}/query?topic=sports`,
    undefined,
    { "x-ftdp-capability": delegated.token }
  );
  assert.equal(wrongTopic.status, 403);

  // Omitted ?topic= on topic-restricted capability denied -> 403
  const missingTopic = await call(
    "GET",
    `/v1/x402/unions/${unionId}/query`,
    undefined,
    { "x-ftdp-capability": delegated.token }
  );
  assert.equal(missingTopic.status, 403);

  // Delegated maxReads quota amplification blocked across sibling children
  const limitedRoot = await call(
    "POST",
    "/v1/access/capabilities/issue",
    {
      aud: enterpriseHolder.publicKeyBase58,
      res: `union:${unionId}`,
      act: ["query", "delegate"],
      maxReads: 1,
      ttlSec: 3600,
    },
    { "x-ftdp-api-key": apiKey }
  );
  assert.equal(limitedRoot.status, 201);
  const limitedRootToken = limitedRoot.json.token as string;
  const subAgent2 = generateEd25519CapabilityKeyPair();
  const childA = delegateCapabilityToken(
    {
      parentToken: limitedRootToken,
      aud: subAgent.publicKeyBase58,
      act: ["query"],
      maxReads: 1,
      iat: nowSec,
      exp: nowSec + 1800,
    },
    enterpriseHolder.secretKeyHex
  );
  const childB = delegateCapabilityToken(
    {
      parentToken: limitedRootToken,
      aud: subAgent2.publicKeyBase58,
      act: ["query"],
      maxReads: 1,
      iat: nowSec,
      exp: nowSec + 1800,
    },
    enterpriseHolder.secretKeyHex
  );
  const childARes = await call(
    "GET",
    `/v1/x402/unions/${unionId}/query`,
    undefined,
    { "x-ftdp-capability": childA.token }
  );
  assert.equal(childARes.status, 200);
  const childBRes = await call(
    "GET",
    `/v1/x402/unions/${unionId}/query`,
    undefined,
    { "x-ftdp-capability": childB.token }
  );
  assert.equal(childBRes.status, 429);

  // Stranger cannot mint capability for a union without a pass or operator key
  const unauthMint = await call(
    "POST",
    "/v1/access/capabilities/issue",
    { res: `union:${unionId}`, act: ["query"] },
    { Authorization: `Bearer ${strangerJwt}` }
  );
  assert.equal(unauthMint.status, 403);

  // 4. Solana L1 Force-Revoke targeting parent revHash cascades and immediately invalidates delegated child!
  const { publicKey: solPub, privateKey: solPriv } = crypto.generateKeyPairSync("ed25519");
  const solSpki = solPub.export({ format: "der", type: "spki" });
  const solPubB58 = base58Encode(solSpki.subarray(solSpki.length - 32));
  const tsIso = new Date(nowSec * 1000).toISOString();
  const nonce = "a1b2c3d4e5f60708";
  const signMsg = formatForceRevokeSigningMessage({
    u: "*",
    w: solPubB58,
    ch: rootCapMeta.revHash,
    ts: tsIso,
    n: nonce,
  });
  const sigB58 = base58Encode(crypto.sign(null, Buffer.from(signMsg, "utf8"), solPriv));
  const revokeIngest = await call("POST", "/v1/consent/force-revoke/ingest", {
    memoPayload: { p: "ftdp", v: 1, t: "revoke", u: "*", w: solPubB58, ch: rootCapMeta.revHash, ts: tsIso, n: nonce, s: sigB58 },
  });
  assert.equal(revokeIngest.status, 201);

  const afterRevoke = await call(
    "GET",
    `/v1/x402/unions/${unionId}/query?topic=ai`,
    undefined,
    { "x-ftdp-capability": rootCapToken }
  );
  assert.equal(afterRevoke.status, 403);

  // Verify via MCP ftdp_verify_capability tool -> reports invalid (revoked)
  const mcpCheck = await call(
    "POST",
    "/mcp",
    {
      jsonrpc: "2.0",
      id: 99,
      method: "tools/call",
      params: { name: "ftdp_verify_capability", arguments: { token: delegated.token } },
    },
    { "x-ftdp-agent-key": catalogKey }
  );
  assert.equal(mcpCheck.status, 200);
  const parsedMcp = JSON.parse(
    ((mcpCheck.json.result as { content: Array<{ text: string }> }).content[0]).text
  ) as { valid: boolean };
  assert.equal(parsedMcp.valid, false);

  // 5. Zero-Operator X25519 Sealed Envelope lifecycle
  const ownerX = generateX25519KeyPair();
  const buyer2X = generateX25519KeyPair();
  const ctx = "private-union:pu_demo:batch-1";
  const { envelope, dekHex } = sealZeroOperatorEnvelope(
    { privateMetric: "high-intent-solar", count: 42 },
    [{ recipientId: "did:privy:buyer-ac-1", publicKeyHex: ownerX.publicKeyHex }],
    ctx
  );

  // Reject plaintext or DEK leaks
  const badLeak = await call(
    "POST",
    "/v1/access/envelopes",
    { label: "Bad Leak", resourceId: "envelope:env-bad", envelope, dekHex },
    { Authorization: `Bearer ${buyerJwt}` }
  );
  assert.equal(badLeak.status, 400);

  // Seed owned Private Data Union fixture so pre-binding ownership guard allows owner and rejects non-existent IDs
  const agAc = ensureAgenticState(store);
  if (!agAc.privateUnions) agAc.privateUnions = {};
  agAc.privateUnions["pu_demo"] = {
    id: "pu_demo",
    ownerId: "did:privy:buyer-ac-1",
  } as any;

  const missingUnionEnv = await call(
    "POST",
    "/v1/access/envelopes",
    { label: "Unknown Union", resourceId: "private-union:pu_nonexistent", envelope },
    { Authorization: `Bearer ${buyerJwt}` }
  );
  assert.equal(missingUnionEnv.status, 404);

  const savedEnv = await call(
    "POST",
    "/v1/access/envelopes",
    { label: "Solar Partner Batch", resourceId: "private-union:pu_demo", envelope },
    { Authorization: `Bearer ${buyerJwt}` }
  );
  assert.equal(savedEnv.status, 201);
  const envId = (savedEnv.json.data as { id: string }).id;
  assert.equal(JSON.stringify(savedEnv.json).includes("high-intent-solar"), false);

  // Owner grants stranger a wrapped DEK (never sends plaintext)
  const wrappedForBuyer2 = wrapDekForRecipient(dekHex, buyer2X.publicKeyHex, ctx);
  const grantEnv = await call(
    "POST",
    `/v1/access/envelopes/${envId}/grant`,
    { recipientId: "did:privy:stranger-ac", wrappedKey: wrappedForBuyer2 },
    { Authorization: `Bearer ${buyerJwt}` }
  );
  assert.equal(grantEnv.status, 200);

  // Stranger cannot spoof ?recipientId= to fetch owner's wrapped DEK (IDOR blocked)
  const idorEnv = await call(
    "GET",
    `/v1/access/envelopes/${envId}?recipientId=${encodeURIComponent("did:privy:buyer-ac-1")}`,
    undefined,
    { Authorization: `Bearer ${strangerJwt}` }
  );
  assert.equal(idorEnv.status, 403);

  // Buyer 2 fetches ONLY their wrapped DEK + ciphertext and decrypts locally
  const fetchedEnv = await call(
    "GET",
    `/v1/access/envelopes/${envId}`,
    undefined,
    { Authorization: `Bearer ${strangerJwt}` }
  );
  assert.equal(fetchedEnv.status, 200);
  const envData = (fetchedEnv.json.data as { envelope: typeof envelope }).envelope;
  assert.equal(Object.keys(envData.wrappedKeys).length, 1);
  assert.deepEqual(
    openZeroOperatorEnvelope(envData, "did:privy:stranger-ac", buyer2X.privateKeyHex, ctx),
    { privateMetric: "high-intent-solar", count: 42 }
  );

  // Owner revokes buyer 2 -> immediately denied (403)
  const revBuyer2 = await call(
    "DELETE",
    `/v1/access/envelopes/${envId}/recipients/${encodeURIComponent("did:privy:stranger-ac")}`,
    undefined,
    { Authorization: `Bearer ${buyerJwt}` }
  );
  assert.equal(revBuyer2.status, 200);
  const deniedEnv = await call(
    "GET",
    `/v1/access/envelopes/${envId}`,
    undefined,
    { Authorization: `Bearer ${strangerJwt}` }
  );
  assert.equal(deniedEnv.status, 403);

  // 6. Solana On-Chain AccessGrant Companion PDA lookup
  const badSol = await call("GET", `/v1/access/solana-grant/${unionId}/not-a-pubkey`);
  assert.equal(badSol.status, 400);
  const solLookup = await call("GET", `/v1/access/solana-grant/${unionId}/${solPubB58}`);
  assert.equal(solLookup.status, 200);
  const solData = solLookup.json.data as { accessGrantPda: string; grantInstructionPlan: { dataBase64: string } };
  assert.ok(solData.accessGrantPda.length >= 32);
  assert.ok(solData.grantInstructionPlan.dataBase64.length > 10);
});
