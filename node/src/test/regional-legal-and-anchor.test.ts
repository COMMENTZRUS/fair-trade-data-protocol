import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { createFtdpServer } from "../server";
import { FtdpStore } from "../store";
import { signJwt } from "../auth";
import { ensureAgenticState } from "../agentic/agenticStore";
import { PiiEnvelopeCrypto } from "../piiCrypto";

function sha256Prefixed(input: string): string {
  return `0x${crypto.createHash("sha256").update(input, "utf8").digest("hex")}`;
}

test("Regional legal wording snapshots, edge geo auto-tagging & DefraDB zero-PII epoch replication", async () => {
  const store = new FtdpStore();
  ensureAgenticState(store);
  const jwtSecret = "regional-legal-jwt-secret-123456789012345";
  const apiKey = "regional-legal-admin-key";
  const nowSec = 1_750_800_000;
  const depId = "dep_regional_legal";
  const writeToken = "wt_regional_legal_token_123456789";
  const ownerPrivyId = "did:privy:owner_regional";
  const ownerWallet = "0x7777777777777777777777777777777777777777";

  store.state.deployments[depId] = {
    id: depId,
    organizationId: "org_reg",
    name: "Global Shop",
    adminAddress: ownerWallet,
    ownerEmail: "owner@global.example",
    ownerPrivyId,
    flags: [],
    createdAt: nowSec,
  } as any;
  store.setDeploymentWriteToken(
    depId,
    crypto.createHash("sha256").update(writeToken, "utf8").digest("hex")
  );

  const replicatedAnon: Array<Record<string, unknown>> = [];
  const mockDefraClient = {
    upsertConsentState: async () => undefined,
    createAnonRecord: async (rec: Record<string, unknown>) => {
      replicatedAnon.push(rec);
      return { docId: "bae-mock-compliance-epoch" };
    },
  } as any;

  const srv = createFtdpServer({
    store,
    apiKey,
    jwtSecret,
    piiCrypto: new PiiEnvelopeCrypto("regional-legal-pii-master-key-32-bytes!"),
    defraClient: mockDefraClient,
    nowSec: () => nowSec,
  });

  const ownerJwt = signJwt(
    {
      sub: ownerPrivyId,
      privyUserId: ownerPrivyId,
      authProvider: "privy",
      wallet: ownerWallet,
      iat: nowSec,
      exp: nowSec + 86_400,
    },
    jwtSecret
  );

  // 1. Edge region auto-detection endpoint (`/v1/compliance/legal-text`)
  const euRes = await srv.fetchImpl("http://ftdp.local/v1/compliance/legal-text", {
    headers: { "CF-IPCountry": "DE" },
  });
  assert.equal(euRes.status, 200);
  const eu = (await euRes.json()) as {
    detected: { jurisdiction: string; country: string };
    active: { version: string; optInText: string; optOutText: string; optInTextHash: string; statutoryReferences: string[] };
  };
  assert.equal(eu.detected.jurisdiction, "GDPR");
  assert.equal(eu.detected.country, "DE");
  assert.equal(eu.active.version, "2026-04-v1");
  assert.match(eu.active.optInText, /withdraw consent/i);
  assert.match(eu.active.optOutText, /Art\. 17/i);

  const caRes = await srv.fetchImpl("http://ftdp.local/v1/compliance/legal-text", {
    headers: { "X-Vercel-IP-Country": "US", "X-Vercel-IP-Country-Region": "CA" },
  });
  assert.equal(((await caRes.json()) as { detected: { jurisdiction: string } }).detected.jurisdiction, "CCPA");

  const smsRes = await srv.fetchImpl("http://ftdp.local/v1/compliance/legal-text?channel=sms", {
    headers: { "CF-IPCountry": "US" },
  });
  assert.equal(((await smsRes.json()) as { detected: { jurisdiction: string } }).detected.jurisdiction, "TCPA");

  const aiRes = await srv.fetchImpl("http://ftdp.local/v1/compliance/legal-text?purposes=ai_training", {
    headers: { "CF-IPCountry": "FR" },
  });
  assert.equal(((await aiRes.json()) as { detected: { jurisdiction: string } }).detected.jurisdiction, "EU_AI_ACT");

  // 2. Opt-in with AUTO jurisdiction from CDN header stores full legal wording + hash
  const aliceHash = sha256Prefixed(`${depId}:contact:alice@eu.example`);
  const optRes = await srv.fetchImpl("http://ftdp.local/v1/compliance/opt-ins", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-ftdp-write-token": writeToken,
      "CF-IPCountry": "DE",
    },
    body: JSON.stringify({
      deploymentId: depId,
      subjectHash: aliceHash,
      purposes: ["marketing_email"],
      contactPayload: { email: "alice@eu.example" },
    }),
  });
  assert.equal(optRes.status, 201);
  const optJson = (await optRes.json()) as {
    consent: {
      jurisdiction: string;
      regionSource: string;
      detectedCountry: string;
      consentTextVersion: string;
      consentTextSnapshot: string;
      consentTextHash: string;
      consentProofHash: string;
      statutoryReferences: string[];
    };
  };
  assert.equal(optJson.consent.jurisdiction, "GDPR");
  assert.equal(optJson.consent.regionSource, "cdn_header");
  assert.equal(optJson.consent.detectedCountry, "DE");
  assert.equal(optJson.consent.consentTextVersion, "2026-04-v1");
  assert.equal((optJson.consent as { policyVersion?: string }).policyVersion, "2026-04");
  assert.match(optJson.consent.consentTextSnapshot, /freely give specific, informed/i);
  assert.match(optJson.consent.consentTextHash, /^0x[0-9a-f]{64}$/);
  assert.ok(optJson.consent.statutoryReferences.length >= 3);

  // Reject unknown explicit jurisdiction instead of silent fallback
  const badJurRes = await srv.fetchImpl("http://ftdp.local/v1/compliance/opt-ins", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-write-token": writeToken },
    body: JSON.stringify({
      deploymentId: depId,
      subjectHash: aliceHash,
      jurisdiction: "MARS_PRIVACY",
    }),
  });
  assert.equal(badJurRes.status, 400);

  // Reject raw PII accidentally placed inside custom consent wording
  const badTextRes = await srv.fetchImpl("http://ftdp.local/v1/compliance/opt-ins", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-write-token": writeToken },
    body: JSON.stringify({
      deploymentId: depId,
      subjectHash: aliceHash,
      consentTextSnapshot: "I authorize emailing alice@eu.example forever",
    }),
  });
  assert.equal(badTextRes.status, 400);

  // 3. Revocation snapshots exact regional OPT-OUT legal wording
  const revRes = await srv.fetchImpl("http://ftdp.local/v1/compliance/revocations", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-ftdp-write-token": writeToken,
      "CF-IPCountry": "DE",
    },
    body: JSON.stringify({ deploymentId: depId, subjectHash: aliceHash, reason: "user_opt_out" }),
  });
  assert.equal(revRes.status, 200);
  const revJson = (await revRes.json()) as {
    jurisdiction: string;
    revocationTextVersion: string;
    revocationTextSnapshot: string;
    revocationTextHash: string;
  };
  assert.equal(revJson.jurisdiction, "GDPR");
  assert.equal(revJson.revocationTextVersion, "2026-04-v1");
  assert.match(revJson.revocationTextSnapshot, /cryptographic erasure/i);
  assert.match(revJson.revocationTextHash, /^0x[0-9a-f]{64}$/);

  // Public proof verifier exposes BOTH opt-in & opt-out wording with zero raw email
  const verRes = await srv.fetchImpl(
    `http://ftdp.local/v1/compliance/proofs/${optJson.consent.consentProofHash}/verify`
  );
  assert.equal(verRes.status, 200);
  const verText = await verRes.text();
  assert.ok(!verText.includes("alice@eu.example"));
  const ver = JSON.parse(verText) as {
    consentTextSnapshot: string;
    revocationTextSnapshot: string;
    consentTextHash: string;
    revocationTextHash: string;
  };
  assert.ok(ver.consentTextSnapshot.length > 40);
  assert.ok(ver.revocationTextSnapshot.length > 40);
  assert.match(ver.consentTextHash, /^0x[0-9a-f]{64}$/);
  assert.match(ver.revocationTextHash, /^0x[0-9a-f]{64}$/);

  // 4. Prove epoch replicates zero-PII record to federated DefraDB & does NOT inherit union anchor when unconfigured
  const ag = ensureAgenticState(store);
  const unionAnchorSig = "5UnionAnchorSig111111111111111111111111111111111111111111111111111111111111111111111111";
  ag.solanaEpochAnchor = {
    txSignature: unionAnchorSig,
    cluster: "mainnet-beta",
    signerMode: "local-keypair",
    signerAddress: "11111111111111111111111111111111",
    memoProgramId: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
    memo: "ftdp:zk-epoch:v1|union",
    networkDigest: "0x" + "11".repeat(32),
    pinnedImageId: "0x" + "22".repeat(32),
    groth16VkDigest: "0x" + "33".repeat(32),
    unionCount: 4,
    piiFields: 0,
    arweaveTxId: "UnionArweaveTxId123456789012345678901234567",
    arweaveUrl: "https://arweave.net/UnionArweaveTxId123456789012345678901234567",
    anchoredAt: nowSec - 60,
    explorerUrl: `https://solscan.io/tx/${unionAnchorSig}`,
  };

  const prevSolKey = process.env.FTDP_SOLANA_ANCHOR_SECRET_KEY;
  const prevPrivyId = process.env.FTDP_PRIVY_ANCHOR_WALLET_ID;
  delete process.env.FTDP_SOLANA_ANCHOR_SECRET_KEY;
  delete process.env.FTDP_PRIVY_ANCHOR_WALLET_ID;
  try {
    const proveRes = await srv.fetchImpl(
      `http://ftdp.local/v1/compliance/deployments/${depId}/epochs/prove`,
      { method: "POST", headers: { Authorization: `Bearer ${ownerJwt}` } }
    );
    assert.equal(proveRes.status, 201);
    const proved = (await proveRes.json()) as {
      epoch: { defraSyncStatus: string; anchorStatus: string; arweaveUrl: string | null; solanaTxSignature: string | null };
    };
    assert.equal(proved.epoch.defraSyncStatus, "synced");
    assert.equal(proved.epoch.anchorStatus, "unconfigured");
    assert.equal(proved.epoch.arweaveUrl, null);
    assert.equal(proved.epoch.solanaTxSignature, null);
    assert.equal(ag.solanaEpochAnchor.txSignature, unionAnchorSig);
    assert.equal(replicatedAnon.length, 1);
    assert.ok(!JSON.stringify(replicatedAnon[0]).includes("alice@eu.example"));
    assert.equal((replicatedAnon[0].anon as { piiFields: number }).piiFields, 0);
  } finally {
    if (prevSolKey !== undefined) process.env.FTDP_SOLANA_ANCHOR_SECRET_KEY = prevSolKey;
    if (prevPrivyId !== undefined) process.env.FTDP_PRIVY_ANCHOR_WALLET_ID = prevPrivyId;
  }

  // 5. Dedicated compliance epoch Arweave Turbo + Solana Memo anchor validates strict zero-PII schema & preserves union anchor
  const { assertPublicZeroPiiArweavePayload } = await import("../agentic/arweaveAnchor");
  const { proveComplianceEpoch } = await import("../agentic/complianceProofs");
  const kpPair = crypto.generateKeyPairSync("ed25519");
  const jwk = kpPair.privateKey.export({ format: "jwk" }) as { d: string; x: string };
  const secret64 = Buffer.concat([Buffer.from(jwk.d, "base64url"), Buffer.from(jwk.x, "base64url")]);
  const prevArEnabled = process.env.FTDP_ARWEAVE_DA_ENABLED;
  process.env.FTDP_SOLANA_ANCHOR_SECRET_KEY = JSON.stringify(Array.from(secret64));
  process.env.FTDP_ARWEAVE_DA_ENABLED = "true";

  const uploadedArtifacts: Array<{ schema: string; txId: string; body: Record<string, unknown> }> = [];
  const validMockSolSig = "5".repeat(87);
  const fakeAnchorFetch: typeof fetch = async (input, init) => {
    const u = String(input);
    if (u.includes("ardrive.io")) {
      const buf = Buffer.from(init?.body as Uint8Array);
      // ANS-104 Solana DataItem: [u16 sigType LE=2][64-byte Ed25519 signature][...]
      const expectedTxId = crypto.createHash("sha256").update(buf.subarray(2, 66)).digest("base64url");
      const rawJson = buf.toString("utf8");
      const start = rawJson.indexOf('{"schema":"ftdp-');
      if (start >= 0) {
        const parsed = JSON.parse(rawJson.slice(start)) as Record<string, unknown>;
        assertPublicZeroPiiArweavePayload(parsed, parsed.schema as "ftdp-union-epoch-receipt.v1" | "ftdp-consent-revocation-root.v1");
        uploadedArtifacts.push({ schema: String(parsed.schema), txId: expectedTxId, body: parsed });
      }
      return new Response(JSON.stringify({ id: expectedTxId }), { status: 200 });
    }
    const rpc = JSON.parse(String(init?.body || "{}"));
    if (rpc.method === "getLatestBlockhash") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: { context: { slot: 123456 }, value: { blockhash: "11111111111111111111111111111111" } },
        }),
        { status: 200 }
      );
    }
    if (rpc.method === "sendTransaction") {
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: 2, result: validMockSolSig }),
        { status: 200 }
      );
    }
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        result: { value: [{ confirmationStatus: "confirmed", err: null }] },
      }),
      { status: 200 }
    );
  };

  try {
    const anchoredRes = await proveComplianceEpoch({
      store,
      deploymentId: depId,
      signingSecret: jwtSecret,
      nowSec: nowSec + 5,
      apiBaseUrl: "http://ftdp.local",
      defraClient: mockDefraClient,
      fetchImpl: fakeAnchorFetch,
    });
    assert.equal(anchoredRes.epoch.anchorStatus, "anchored");
    assert.equal(uploadedArtifacts.length, 2);
    assert.equal(anchoredRes.epoch.arweaveUrl, `https://arweave.net/${uploadedArtifacts[0].txId}`);
    assert.equal(anchoredRes.epoch.revocationArweaveUrl, `https://arweave.net/${uploadedArtifacts[1].txId}`);
    assert.equal(anchoredRes.epoch.solanaTxSignature, validMockSolSig);
    // Data Union global anchor MUST remain untouched!
    assert.equal(ag.solanaEpochAnchor.txSignature, unionAnchorSig);
    assert.deepEqual(
      uploadedArtifacts.map((a) => a.schema),
      ["ftdp-union-epoch-receipt.v1", "ftdp-consent-revocation-root.v1"]
    );

    // Calling proveComplianceEpoch again within cooldown skips redundant anchor broadcast
    const cooledRes = await proveComplianceEpoch({
      store,
      deploymentId: depId,
      signingSecret: jwtSecret,
      nowSec: nowSec + 10,
      apiBaseUrl: "http://ftdp.local",
      defraClient: mockDefraClient,
      fetchImpl: fakeAnchorFetch,
    });
    assert.equal(cooledRes.epoch.anchorStatus, "skipped");
    assert.equal(uploadedArtifacts.length, 2, "Cooldown must prevent redundant Arweave/Solana broadcasts");
  } finally {
    if (prevSolKey === undefined) delete process.env.FTDP_SOLANA_ANCHOR_SECRET_KEY;
    else process.env.FTDP_SOLANA_ANCHOR_SECRET_KEY = prevSolKey;
    if (prevArEnabled === undefined) delete process.env.FTDP_ARWEAVE_DA_ENABLED;
    else process.env.FTDP_ARWEAVE_DA_ENABLED = prevArEnabled;
  }
});
