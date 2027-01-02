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

test("Post-SSL Protocol: domain manifest, outbound headers, cascading deletion certificates, Groth16 link & Free Let's Encrypt tier", async () => {
  const store = new FtdpStore();
  ensureAgenticState(store);
  const jwtSecret = "post-ssl-jwt-secret-12345678901234567890";
  const apiKey = "post-ssl-admin-key";
  let nowSec = 1_750_700_000;
  const depId = "dep_post_ssl_shop";
  const writeToken = "wt_post_ssl_secret_123456789";
  const ownerPrivyId = "did:privy:owner_post_ssl";
  const ownerWallet = "0x6666666666666666666666666666666666666666";

  store.state.deployments[depId] = {
    id: depId,
    organizationId: "org_ssl",
    name: "Post-SSL Coffee Co",
    adminAddress: ownerWallet,
    ownerEmail: "owner@coffee.example",
    ownerPrivyId,
    flags: [],
    createdAt: nowSec,
  } as any;
  store.setDeploymentWriteToken(
    depId,
    crypto.createHash("sha256").update(writeToken, "utf8").digest("hex")
  );

  const capturedWebhookHeaders: Array<Record<string, string>> = [];
  const srv = createFtdpServer({
    store,
    apiKey,
    jwtSecret,
    piiCrypto: new PiiEnvelopeCrypto("post-ssl-pii-master-key-32-bytes-min!"),
    nowSec: () => nowSec,
    outboundFetchOpts: {
      lookupAll: async () => [{ address: "93.184.216.34", family: 4 as const }],
      fetchImpl: (async (url: string | URL, init?: RequestInit) => {
        const u = String(url);
        if (u.endsWith("/.well-known/ftdp-consent.json")) {
          const built = await srv.fetchImpl(`https://ftdp.example/v1/compliance/deployments/${depId}/manifest`, {
            headers: { "x-forwarded-proto": "https", host: "ftdp.example" },
          });
          const json = (await built.json()) as { manifest: unknown };
          return new Response(JSON.stringify(json.manifest), { status: 200 });
        }
        const h: Record<string, string> = {};
        new Headers(init?.headers).forEach((v, k) => {
          h[k.toLowerCase()] = v;
        });
        capturedWebhookHeaders.push(h);
        return new Response(
          JSON.stringify({ ok: true, ackHash: sha256Prefixed("hubspot-deleted-ok") }),
          { status: 200 }
        );
      }) as typeof fetch,
    },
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

  // 1. Free "Let's Encrypt" Tier endpoint
  const tiersRes = await srv.fetchImpl("http://ftdp.local/v1/compliance/tiers");
  assert.equal(tiersRes.status, 200);
  const tiersJson = (await tiersRes.json()) as {
    currency: string;
    zeroUtilityTokens: boolean;
    tiers: Array<{ id: string; priceMonthlyUsdc: number; foreverFree: boolean }>;
  };
  assert.equal(tiersJson.currency, "USDC");
  assert.equal(tiersJson.zeroUtilityTokens, true);
  assert.equal(tiersJson.tiers.length, 2);
  assert.equal(tiersJson.tiers[0].id, "payg-consent");
  assert.equal(tiersJson.tiers[0].priceMonthlyUsdc, 0);
  assert.equal(tiersJson.tiers[0].foreverFree, false);
  assert.equal(tiersJson.tiers[1].id, "enterprise-custom");

  // 2. Domain-Level Consent Manifest (/.well-known/ftdp-consent.json)
  const putManRes = await srv.fetchImpl(
    `http://ftdp.local/v1/compliance/deployments/${depId}/manifest`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerJwt}` },
      body: JSON.stringify({
        domain: "coffee.example",
        policyVersion: "2026-04",
        allowedPurposes: ["marketing_email", "marketing_sms"],
        jurisdictions: ["GDPR", "TCPA"],
        subProcessors: [
          { id: "hubspot", name: "HubSpot", role: "crm" },
          { id: "klaviyo", name: "Klaviyo", role: "esp" },
        ],
      }),
    }
  );
  assert.equal(putManRes.status, 200);
  const putMan = (await putManRes.json()) as {
    wellKnownPath: string;
    manifestHash: string;
    manifest: { schema: string; domain: string; subProcessors: unknown[] };
  };
  assert.equal(putMan.wellKnownPath, "/.well-known/ftdp-consent.json");
  assert.equal(putMan.manifest.schema, "ftdp-consent-manifest.v1");
  assert.equal(putMan.manifest.subProcessors.length, 2);

  // Remote manifest verification returns padlockStatus: verified_permission
  const verManRes = await srv.fetchImpl("http://ftdp.local/v1/compliance/manifest/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ domain: "coffee.example" }),
  });
  assert.equal(verManRes.status, 200);
  const verMan = (await verManRes.json()) as { valid: boolean; padlockStatus: string; domain: string };
  assert.equal(verMan.valid, true);
  assert.equal(verMan.padlockStatus, "verified_permission");
  assert.equal(verMan.domain, "coffee.example");

  // 3. Subscribe webhook & check Standard Outbound Headers (X-FTDP-Consent-Proof, X-FTDP-Receipt, X-FTDP-Manifest)
  await srv.fetchImpl("http://ftdp.local/v1/webhooks", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-api-key": apiKey },
    body: JSON.stringify({
      url: "https://hooks.coffee.example/ftdp",
      secret: "whsec_post_ssl_secret_1234567890",
      events: ["compliance.opt_in_recorded", "compliance.revoked"],
    }),
  });

  const aliceHash = sha256Prefixed(`${depId}:contact:alice@coffee.example`);
  const optRes = await srv.fetchImpl("http://ftdp.local/v1/compliance/opt-ins", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-write-token": writeToken },
    body: JSON.stringify({
      deploymentId: depId,
      subjectHash: aliceHash,
      purposes: ["marketing_email"],
      jurisdiction: "GDPR",
      contactPayload: { email: "alice@coffee.example" },
    }),
  });
  assert.equal(optRes.status, 201);
  const optJson = (await optRes.json()) as {
    consent: { consentProofHash: string; consentId: string };
    outboundHeaders: Record<string, string>;
  };
  assert.equal(optRes.headers.get("x-ftdp-consent-proof"), optJson.consent.consentProofHash);
  assert.equal(optRes.headers.get("x-ftdp-receipt"), optJson.consent.consentId);
  assert.equal(optRes.headers.get("x-ftdp-manifest"), putMan.manifestHash);
  assert.equal(capturedWebhookHeaders[0]["x-ftdp-consent-proof"], optJson.consent.consentProofHash);
  assert.equal(capturedWebhookHeaders[0]["x-ftdp-receipt"], optJson.consent.consentId);
  assert.equal(capturedWebhookHeaders[0]["x-ftdp-manifest"], putMan.manifestHash);

  // Verify single-header check endpoint
  const hdrVerRes = await srv.fetchImpl("http://ftdp.local/v1/compliance/headers/verify", {
    headers: { "X-FTDP-Consent-Proof": optJson.consent.consentProofHash },
  });
  assert.equal(hdrVerRes.status, 200);
  assert.equal(((await hdrVerRes.json()) as { headerVerified: boolean }).headerVerified, true);

  // 4. Cascading Sub-Processor Revocation Receipts (Chain-of-Custody Deletion Certificate)
  const revRes = await srv.fetchImpl("http://ftdp.local/v1/compliance/revocations", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-write-token": writeToken },
    body: JSON.stringify({ deploymentId: depId, subjectHash: aliceHash, reason: "gdpr_erasure" }),
  });
  assert.equal(revRes.status, 200);
  const revJson = (await revRes.json()) as { revocationProofHash: string; deletionCertificateUrl: string };
  assert.ok(revJson.deletionCertificateUrl.includes(revJson.revocationProofHash));

  // Sub-processors post signed deletion acks at T+2s and T+3s
  nowSec += 2;
  const ackHs = await srv.fetchImpl(
    `http://ftdp.local/v1/compliance/revocations/${revJson.revocationProofHash}/ack`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-ftdp-write-token": writeToken },
      body: JSON.stringify({ processorId: "hubspot", ackHash: sha256Prefixed("hs-erased") }),
    }
  );
  assert.equal(ackHs.status, 200);

  nowSec += 1;
  const ackKl = await srv.fetchImpl(
    `http://ftdp.local/v1/compliance/revocations/${revJson.revocationProofHash}/ack`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-ftdp-write-token": writeToken },
      body: JSON.stringify({ processorId: "klaviyo", ackHash: sha256Prefixed("kl-erased") }),
    }
  );
  assert.equal(ackKl.status, 200);

  // Prove Groth16 exclusion epoch -> automatically attached to deletion certificate!
  const proveRes = await srv.fetchImpl(
    `http://ftdp.local/v1/compliance/deployments/${depId}/epochs/prove`,
    { method: "POST", headers: { Authorization: `Bearer ${ownerJwt}` } }
  );
  assert.equal(proveRes.status, 201);
  const epochId = ((await proveRes.json()) as { epoch: { epochId: string } }).epoch.epochId;

  const certRes = await srv.fetchImpl(
    `http://ftdp.local/v1/compliance/revocations/${revJson.revocationProofHash}/certificate`
  );
  assert.equal(certRes.status, 200);
  const certText = await certRes.text();
  assert.ok(!certText.includes("alice@coffee.example"), "Certificate must contain zero raw PII");
  const cert = JSON.parse(certText) as {
    certificateStatus: string;
    groth16EpochId: string;
    piiFields: number;
    timeline: string[];
    certificateDigest: string;
  };
  assert.equal(cert.certificateStatus, "complete");
  assert.equal(cert.groth16EpochId, epochId);
  assert.equal(cert.piiFields, 0);
  assert.ok(cert.timeline.some((l) => l.includes("HubSpot acked at T+2s")));
  assert.ok(cert.timeline.some((l) => l.includes("Klaviyo acked at T+3s")));
  assert.ok(cert.timeline.some((l) => l.includes(epochId)));
  assert.match(cert.certificateDigest, /^0x[0-9a-f]{64}$/);
});
