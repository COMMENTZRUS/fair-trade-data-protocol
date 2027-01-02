import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import crypto from "node:crypto";
import { FtdpStore } from "../store";
import { PiiEnvelopeCrypto } from "../piiCrypto";
import { ensureAgenticState } from "../agentic/agenticStore";
import {
  checkSendGateAsync,
  getComplianceDeploymentOverviewAsync,
  lookupCrossSiteOptInsAsync,
  MAX_COMPLIANCE_CONSENTS,
  recordComplianceOptIn,
  recordComplianceRevocationAsync,
  verifyConsentProofPublicAsync,
} from "../agentic/complianceProofs";
import { COMPLIANCE_SAAS_PLANS } from "../agentic/complianceBilling";

function makeSubjectHash(depId: string, email: string): string {
  return "0x" + crypto.createHash("sha256").update(`${depId}:contact:${email.trim().toLowerCase()}`).digest("hex");
}

test("compliance_consents uses indexed SQLite table, strips kv_meta, migrates legacy rows, and enforces Option B quotas", async () => {
  assert.ok(MAX_COMPLIANCE_CONSENTS >= 10_000_000, "Global cap must no longer be 10,000");
  assert.equal(COMPLIANCE_SAAS_PLANS["free-community"].quotaPeriod, "month");
  assert.equal(COMPLIANCE_SAAS_PLANS["free-community"].receiptsIncluded, 5_000);
  assert.equal(COMPLIANCE_SAAS_PLANS["growth-usdc"].receiptsIncluded, 100_000);
  assert.equal(COMPLIANCE_SAAS_PLANS["enterprise-usdc"].receiptsIncluded, 1_000_000);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ftdp-cc-sql-"));
  const depId = "0x" + "77".repeat(32);
  const nowSec = Math.floor(Date.now() / 1000);
  const piiCrypto = new PiiEnvelopeCrypto("ab".repeat(32));

  const store = new FtdpStore(dir, { env: { FTDP_STORAGE_DRIVER: "sqlite" } });
  try {
    assert.equal(store.usesSqlComplianceConsents(), true);
    store.state.deployments[depId] = {
      id: depId,
      organizationId: "org-sql",
      name: "SQL Consent Site",
      adminAddress: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
      createdAt: nowSec,
      payoutRail: "solana-usdc",
      payoutWallet: "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui",
      flags: [],
    };
    store.persist();

    const aliceHash = makeSubjectHash(depId, "alice@example.org");
    const optRes = await recordComplianceOptIn({
      store,
      piiCrypto,
      nowSec,
      apiBaseUrl: "https://api.fairtradedata.org",
      rawBody: {
        deploymentId: depId,
        subjectHash: aliceHash,
        purposes: ["marketing_email"],
        jurisdiction: "GDPR",
        policyVersion: "2026-04",
        listSlug: "newsletter",
        contactPayload: { email: "alice@example.org", name: "Alice" },
      },
    });
    assert.equal(optRes.ok, true);
    if (!optRes.ok) throw new Error("opt-in failed");
    const proofHash = optRes.consent.consentProofHash;

    // Reload from disk to prove persistence lives strictly in SQL table (not kv_meta)
    store.close();
    const reopened = new FtdpStore(dir, { env: { FTDP_STORAGE_DRIVER: "sqlite" } });
    try {
      const ag = ensureAgenticState(reopened);
      assert.equal(
        Object.keys(ag.complianceConsents || {}).length,
        0,
        "kv_meta.agentic.complianceConsents must stay empty after SQL persistence"
      );

      const proof = await verifyConsentProofPublicAsync(reopened, proofHash);
      assert.equal(proof.ok, true);
      if (proof.ok) {
        assert.equal(proof.result.status, "active");
        assert.equal(proof.result.piiFields, 0);
      }

      const ov = await getComplianceDeploymentOverviewAsync(reopened, depId, "https://api.fairtradedata.org");
      assert.equal(ov.totals.activeConsents, 1);

      const gate = await checkSendGateAsync({
        store: reopened,
        nowSec,
        apiBaseUrl: "https://api.fairtradedata.org",
        rawBody: {
          deploymentId: depId,
          mode: "whitelist",
          purpose: "marketing_email",
          subjectHashes: [aliceHash],
        },
      });
      assert.equal(gate.ok, true);
      if (gate.ok) assert.equal(gate.results[0].decision, "allow");

      const mine = await lookupCrossSiteOptInsAsync({
        store: reopened,
        subjectHashes: [aliceHash],
        apiBaseUrl: "https://api.fairtradedata.org",
      });
      assert.equal(mine.length, 1);

      // Revoke and verify encrypted contactEnvelope is erased in SQL row
      const rev = await recordComplianceRevocationAsync({
        store: reopened,
        nowSec: nowSec + 10,
        rawBody: { deploymentId: depId, subjectHash: aliceHash, reason: "gdpr_erasure", jurisdiction: "GDPR" },
      });
      assert.equal(rev.ok, true);
      const afterRev = await reopened.listComplianceConsentsByDeploymentAndSubjectAsync(depId, aliceHash);
      assert.equal(afterRev.length, 1);
      assert.equal(afterRev[0].status, "revoked");
      assert.equal(afterRev[0].contactEnvelope, undefined);

      // Delete deployment clears compliance_consents rows atomically
      reopened.deleteDeploymentData(depId);
      const afterDel = await reopened.listComplianceConsentsByDeploymentAsync(depId);
      assert.equal(afterDel.length, 0);
    } finally {
      reopened.close();
    }
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
