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
  assert.match(optJson.consent.consentTextSnapshot, /freely give specific, informed/i);
  assert.match(optJson.consent.consentTextHash, /^0x[0-9a-f]{64}$/);
  assert.ok(optJson.consent.statutoryReferences.length >= 3);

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

  // 4. Prove epoch replicates zero-PII record to federated DefraDB & sets anchorStatus
  const proveRes = await srv.fetchImpl(
    `http://ftdp.local/v1/compliance/deployments/${depId}/epochs/prove`,
    { method: "POST", headers: { Authorization: `Bearer ${ownerJwt}` } }
  );
  assert.equal(proveRes.status, 201);
  const proved = (await proveRes.json()) as {
    epoch: { defraSyncStatus: string; anchorStatus: string };
  };
  assert.equal(proved.epoch.defraSyncStatus, "synced");
  assert.equal(replicatedAnon.length, 1);
  assert.ok(!JSON.stringify(replicatedAnon[0]).includes("alice@eu.example"));
  assert.equal((replicatedAnon[0].anon as { piiFields: number }).piiFields, 0);
});
