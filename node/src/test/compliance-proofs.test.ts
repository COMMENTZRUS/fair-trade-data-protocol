import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { createFtdpServer } from "../server";
import { FtdpStore } from "../store";
import { signJwt } from "../auth";
import { ensureAgenticState } from "../agentic/agenticStore";
import { ingestForceRevoke, prepareForceRevokePayload } from "../agentic/forceRevoke";
import { PiiEnvelopeCrypto } from "../piiCrypto";

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function base58Encode(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  let x = BigInt("0x" + Buffer.from(bytes).toString("hex"));
  let out = "";
  while (x > 0n) {
    out = BASE58_ALPHABET[Number(x % 58n)] + out;
    x /= 58n;
  }
  for (let i = 0; i < bytes.length && bytes[i] === 0; i++) out = "1" + out;
  return out;
}

function makeSolanaEd25519Keypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const spki = publicKey.export({ type: "spki", format: "der" }) as Buffer;
  const rawPub = spki.subarray(spki.length - 32);
  return {
    pubkeyBase58: base58Encode(rawPub),
    signMessageBase58: (message: string) => base58Encode(crypto.sign(null, Buffer.from(message, "utf8"), privateKey)),
  };
}

function sha256Prefixed(input: string): string {
  return `0x${crypto.createHash("sha256").update(input, "utf8").digest("hex")}`;
}

test("Compliance PaaS: opt-in encryption, Smart Contact Lists, IDOR, GDPR erasure, Solana Force-Revoke, Groth16 proof & MCP", async () => {
  const store = new FtdpStore();
  ensureAgenticState(store);
  const jwtSecret = "compliance-test-jwt-secret-123456789012345678";
  const apiKey = "compliance-admin-key";
  const nowSec = 1_750_500_000;
  const depId = "dep_compliance_site";
  const ownerWallet = "0x3333333333333333333333333333333333333333";

  store.state.deployments[depId] = {
    id: depId,
    organizationId: "org_cmp",
    name: "EU SaaS News",
    adminAddress: ownerWallet,
    ownerEmail: "owner@saas.example",
    ownerPrivyId: "did:privy:owner_cmp",
    flags: [],
    createdAt: nowSec,
  } as any;

  const srv = createFtdpServer({
    store,
    apiKey,
    jwtSecret,
    piiCrypto: new PiiEnvelopeCrypto("compliance-pii-master-key-32-bytes-min!"),
    nowSec: () => nowSec,
  });

  const ownerJwt = signJwt(
    {
      sub: "did:privy:owner_cmp",
      privyUserId: "did:privy:owner_cmp",
      authProvider: "privy",
      wallet: ownerWallet,
      iat: nowSec,
      exp: nowSec + 86_400,
    },
    jwtSecret
  );
  const strangerJwt = signJwt(
    { sub: "stranger@evil.example", wallet: "0x4444444444444444444444444444444444444444", exp: nowSec + 86_400 },
    jwtSecret
  );

  const mkSubject = (email: string) => sha256Prefixed(`${depId}:contact:${email.trim().toLowerCase()}`);

  // 1. Ingest 3 timestamped opt-ins (including a CSV formula injection name to verify neutralization)
  const aliceSub = mkSubject("alice@example.org");
  const bobSub = mkSubject("bob@example.org");
  const carlaSub = mkSubject("carla@example.org");

  // 1. Unauthenticated opt-in is blocked (C4), then owner-authenticated opt-ins succeed
  const unauthOptIn = await srv.fetchImpl("http://ftdp.local/v1/compliance/opt-ins", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      deploymentId: depId,
      subjectHash: aliceSub,
      purposes: ["marketing_email"],
    }),
  });
  assert.equal(unauthOptIn.status, 401);

  const r1 = await srv.fetchImpl("http://ftdp.local/v1/compliance/opt-ins", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerJwt}` },
    body: JSON.stringify({
      deploymentId: depId,
      subjectHash: aliceSub,
      purposes: ["marketing_email", "ai_training"],
      jurisdiction: "GDPR",
      policyVersion: "2026-04",
      listSlug: "newsletter-eu",
      contactPayload: { email: "alice@example.org", name: "=HYPERLINK(\"http://evil\")" },
    }),
  });
  assert.equal(r1.status, 201);
  const j1 = (await r1.json()) as { consent: { consentProofHash: string }; verifyUrl: string };

  const r2 = await srv.fetchImpl("http://ftdp.local/v1/compliance/opt-ins", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerJwt}` },
    body: JSON.stringify({
      deploymentId: depId,
      subjectHash: bobSub,
      purposes: ["marketing_email"],
      jurisdiction: "CCPA",
      policyVersion: "2026-04",
      listSlug: "newsletter-us",
      contactPayload: { email: "bob@example.org", name: "Bob" },
    }),
  });
  assert.equal(r2.status, 201);

  const r3 = await srv.fetchImpl("http://ftdp.local/v1/compliance/opt-ins", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerJwt}` },
    body: JSON.stringify({
      deploymentId: depId,
      subjectHash: carlaSub,
      purposes: ["marketing_email", "ai_training"],
      jurisdiction: "EU_AI_ACT",
      policyVersion: "2026-04",
      listSlug: "newsletter-eu",
      contactPayload: { email: "carla@example.org", name: "Carla" },
    }),
  });
  assert.equal(r3.status, 201);

  // Plaintext emails MUST NEVER appear anywhere in persisted compliance state
  const rawState = JSON.stringify(ensureAgenticState(store).complianceConsents);
  assert.ok(!rawState.includes("alice@example.org"));
  assert.ok(!rawState.includes("bob@example.org"));
  assert.ok(!rawState.includes("carla@example.org"));

  // Reject raw email/PII leaked inside public policyVersion
  const badPii = await srv.fetchImpl("http://ftdp.local/v1/compliance/opt-ins", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerJwt}` },
    body: JSON.stringify({
      deploymentId: depId,
      subjectHash: aliceSub,
      policyVersion: "2026-alice@evil.com",
    }),
  });
  assert.equal(badPii.status, 400);
  assert.match(((await badPii.json()) as { error: string }).error, /pii_forbidden|policyVersion/);

  // 2. Owner-only Smart Contact List + cross-tenant IDOR blocked (403)
  const idorRes = await srv.fetchImpl(`http://ftdp.local/v1/compliance/deployments/${depId}/smart-contacts`, {
    headers: { Authorization: `Bearer ${strangerJwt}` },
  });
  assert.equal(idorRes.status, 403);

  const scJsonRes = await srv.fetchImpl(`http://ftdp.local/v1/compliance/deployments/${depId}/smart-contacts`, {
    headers: { Authorization: `Bearer ${ownerJwt}` },
  });
  assert.equal(scJsonRes.status, 200);
  const scJson = (await scJsonRes.json()) as { count: number; contacts: Array<{ email: string }> };
  assert.equal(scJson.count, 3);

  // CSV formula-injection neutralization
  const csvRes = await srv.fetchImpl(
    `http://ftdp.local/v1/compliance/deployments/${depId}/smart-contacts?format=csv`,
    { headers: { Authorization: `Bearer ${ownerJwt}` } }
  );
  assert.equal(csvRes.status, 200);
  const csvText = await csvRes.text();
  assert.ok(csvText.includes(`"'=HYPERLINK`), "Formula-like CSV cell must be neutralized");

  // HubSpot & Klaviyo formats
  const hsRes = await srv.fetchImpl(
    `http://ftdp.local/v1/compliance/deployments/${depId}/smart-contacts?format=hubspot&listSlug=newsletter-eu`,
    { headers: { Authorization: `Bearer ${ownerJwt}` } }
  );
  assert.equal(hsRes.status, 200);
  assert.equal(((await hsRes.json()) as { inputs: unknown[] }).inputs.length, 2);

  const klRes = await srv.fetchImpl(
    `http://ftdp.local/v1/compliance/deployments/${depId}/smart-contacts?format=klaviyo&purpose=ai_training`,
    { headers: { Authorization: `Bearer ${ownerJwt}` } }
  );
  assert.equal(klRes.status, 200);
  assert.equal(((await klRes.json()) as { data: unknown[] }).data.length, 2);

  // 3. Authenticated GDPR revocation deletes encrypted contactEnvelope & omits oracle count (C4)
  const unauthRev = await srv.fetchImpl("http://ftdp.local/v1/compliance/revocations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ deploymentId: depId, subjectHash: bobSub, reason: "gdpr_erasure", jurisdiction: "GDPR" }),
  });
  assert.equal(unauthRev.status, 401);

  const revRes = await srv.fetchImpl("http://ftdp.local/v1/compliance/revocations", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerJwt}` },
    body: JSON.stringify({ deploymentId: depId, subjectHash: bobSub, reason: "gdpr_erasure", jurisdiction: "GDPR" }),
  });
  assert.equal(revRes.status, 200);
  const revJson = (await revRes.json()) as Record<string, unknown>;
  assert.equal("erasedEnvelopes" in revJson, false, "Revocation response must not leak membership oracle count");
  assert.equal(revJson.revocationRecorded, true);
  assert.equal(
    Object.values(ensureAgenticState(store).complianceConsents || {}).some((c) => c.subjectHash === bobSub && c.contactEnvelope),
    false,
    "Bob's encrypted contactEnvelope must be erased on revocation"
  );

  // 4. Solana L1 Force-Revoke matching Carla's subjectHash excludes Carla automatically
  const sol = makeSolanaEd25519Keypair();
  const prep = prepareForceRevokePayload({
    unionId: "*",
    userSolanaPubkey: sol.pubkeyBase58,
    consentHash: carlaSub,
    nowSec,
  });
  assert.equal(prep.ok, true);
  if (prep.ok) {
    const ing = await ingestForceRevoke({
      store,
      memoPayload: { ...prep.memoTemplate, s: sol.signMessageBase58(prep.signingMessage) },
      source: "api",
      nowSec,
    });
    assert.equal(ing.ok, true);
  }

  const scAfterRes = await srv.fetchImpl(`http://ftdp.local/v1/compliance/deployments/${depId}/smart-contacts`, {
    headers: { Authorization: `Bearer ${ownerJwt}` },
  });
  const scAfter = (await scAfterRes.json()) as { count: number; excludedRevokedCount: number; contacts: Array<{ email: string }> };
  assert.equal(scAfter.count, 1);
  assert.equal(scAfter.excludedRevokedCount, 2);
  assert.equal(scAfter.contacts[0].email, "alice@example.org");

  // 5. Prove real 196B BLS12-381 Groth16 regulatory exclusion epoch & verify publicly
  const proveRes = await srv.fetchImpl(
    `http://ftdp.local/v1/compliance/deployments/${depId}/epochs/prove`,
    { method: "POST", headers: { Authorization: `Bearer ${ownerJwt}` } }
  );
  assert.equal(proveRes.status, 201);
  const proved = (await proveRes.json()) as { epoch: { epochId: string; proofByteLength: number; statement: { activeConsentedCount: number; revokedExcludedCount: number } } };
  assert.equal(proved.epoch.proofByteLength, 196);
  assert.equal(proved.epoch.statement.activeConsentedCount, 1);
  assert.equal(proved.epoch.statement.revokedExcludedCount, 2);

  const verEpochRes = await srv.fetchImpl(
    `http://ftdp.local/v1/compliance/epochs/${proved.epoch.epochId}/verify`
  );
  assert.equal(verEpochRes.status, 200);
  const verEpoch = (await verEpochRes.json()) as { valid: boolean; groth16Verified: boolean; claimMatched: boolean; piiFields: number };
  assert.equal(verEpoch.valid, true);
  assert.equal(verEpoch.groth16Verified, true);
  assert.equal(verEpoch.claimMatched, true);
  assert.equal(verEpoch.piiFields, 0);

  // Single opt-in proof public verifier returns zero-PII inclusion proof
  const verProofRes = await srv.fetchImpl(
    `http://ftdp.local/v1/compliance/proofs/${j1.consent.consentProofHash}/verify`
  );
  assert.equal(verProofRes.status, 200);
  const verProof = (await verProofRes.json()) as { status: string; latestEpoch: { includedInActiveTree: boolean } };
  assert.equal(verProof.status, "active");
  assert.equal(verProof.latestEpoch.includedInActiveTree, true);
  assert.ok(!JSON.stringify(verProof).includes("alice@example.org"));

  // MCP tool ftdp_verify_compliance_epoch works via /mcp
  const keyRes = await srv.fetchImpl("http://ftdp.local/v1/agents/keys", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-api-key": apiKey },
    body: JSON.stringify({ name: "auditor-agent", tenantId: depId, scopes: ["read:catalog"] }),
  });
  const agentKey = ((await keyRes.json()) as { key: string }).key;
  const mcpRes = await srv.fetchImpl("http://ftdp.local/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": agentKey },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "ftdp_verify_compliance_epoch", arguments: { epochId: proved.epoch.epochId } },
    }),
  });
  assert.equal(mcpRes.status, 200);
  const mcpJson = (await mcpRes.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
  assert.ok(!mcpJson.result.isError);
  const mcpPayload = JSON.parse(mcpJson.result.content[0].text) as { groth16Verified: boolean; valid: boolean; piiFields: number };
  assert.equal(mcpPayload.valid, true);
  assert.equal(mcpPayload.groth16Verified, true);
  assert.equal(mcpPayload.piiFields, 0);

  // Tamper detection on compliance epoch statement fails verification
  ensureAgenticState(store).complianceEpochs![proved.epoch.epochId].statement.revokedExcludedCount = 0;
  const tamperRes = await srv.fetchImpl(
    `http://ftdp.local/v1/compliance/epochs/${proved.epoch.epochId}/verify`
  );
  const tamper = (await tamperRes.json()) as { valid: boolean; claimMatched: boolean };
  assert.equal(tamper.valid, false);
  assert.equal(tamper.claimMatched, false);

  // 6. No-auth simulator returns verified Groth16 exclusion proof
  const simRes = await srv.fetchImpl("http://ftdp.local/v1/compliance/simulate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jurisdiction: "EU_AI_ACT",
      contacts: [
        { email: "sim1@example.org", purposes: ["ai_training"], revoked: false },
        { email: "sim2@example.org", purposes: ["ai_training"], revoked: true },
      ],
    }),
  });
  assert.equal(simRes.status, 200);
  const sim = (await simRes.json()) as { valid: boolean; groth16Verified: boolean; piiFields: number; proofByteLength: number };
  assert.equal(sim.valid, true);
  assert.equal(sim.groth16Verified, true);
  assert.equal(sim.piiFields, 0);
  assert.equal(sim.proofByteLength, 196);
});
