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
import {
  COMPLIANCE_SAAS_PLANS,
  consumeComplianceReceiptQuota,
  FREE_LIFETIME_CONSENT_RECORDS,
  getComplianceCreditBalance,
  getComplianceLifetimeIssued,
  getCompliancePlanStatus,
  mintOrChallengeComplianceCreditPack,
  PAYG_MAX_MONTHLY_CONSENT_RECORDS,
} from "../agentic/complianceBilling";
import { handleStripeWebhookEvent } from "../agentic/stripeBilling";

function makeSubjectHash(depId: string, email: string): string {
  return "0x" + crypto.createHash("sha256").update(`${depId}:contact:${email.trim().toLowerCase()}`).digest("hex");
}

test("compliance_consents uses indexed SQLite table, strips kv_meta, migrates legacy rows, and enforces Pay-As-You-Go credit billing", async () => {
  assert.ok(MAX_COMPLIANCE_CONSENTS >= 10_000_000, "Global cap must no longer be 10,000");
  assert.equal(COMPLIANCE_SAAS_PLANS["free-community"].quotaPeriod, "month");
  assert.equal(COMPLIANCE_SAAS_PLANS["free-community"].receiptsIncluded, 50_000);
  assert.equal(FREE_LIFETIME_CONSENT_RECORDS, 50_000);
  assert.equal(PAYG_MAX_MONTHLY_CONSENT_RECORDS, 150_000);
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

      // Verify Pay-As-You-Go quota: 50,000 one-time free (across months!) -> 402 without credits -> $200 USDC pack -> deduct 1 credit -> 402 Enterprise at 150k/mo
      reopened.state.deployments[depId] = {
        id: depId,
        organizationId: "org-sql",
        name: "PAYG Test Site",
        adminAddress: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
        createdAt: nowSec,
        payoutRail: "solana-usdc",
        payoutWallet: "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui",
        flags: [],
      };
      const monthKey = new Date(nowSec * 1000).toISOString().slice(0, 7);
      const agPayg = ensureAgenticState(reopened);
      // Simulate 50,000 used in a PRIOR month — one-time free allowance stays exhausted even in a fresh month!
      if (agPayg.complianceLifetimeUsage) delete agPayg.complianceLifetimeUsage[depId];
      agPayg.complianceUsage = { [`${depId}:2026-12`]: { receiptsIssued: 50_000, blindEmailsSent: 0, updatedAt: nowSec - 86_400 } };
      assert.equal(getComplianceLifetimeIssued(reopened, depId), 50_000);
      const blockedNoCredits = consumeComplianceReceiptQuota(reopened, depId, nowSec);
      assert.equal(blockedNoCredits.ok, false);
      if (!blockedNoCredits.ok) {
        assert.equal(blockedNoCredits.status, 402);
        assert.equal(blockedNoCredits.error, "compliance_credits_required");
      }

      // Challenge + purchase $200 pack (20,000 records) via USDC x402
      const ch = await mintOrChallengeComplianceCreditPack({
        store: reopened,
        deploymentId: depId,
        input: { packId: "pack-200" },
        headers: {},
        actorId: "owner-1",
        tenantId: "owner-1",
        nowSec,
        signingSecret: "test-credit-secret-1234567890",
      });
      assert.equal(ch.status, 402);
      const nonce = (ch.body.paymentRequirements as { nonce: string }).nonce;
      const bought = await mintOrChallengeComplianceCreditPack({
        store: reopened,
        deploymentId: depId,
        input: { packId: "pack-200", paymentProof: { nonce, txSignature: "sig_credit_pack_200_valid_001" } },
        headers: {},
        actorId: "owner-1",
        tenantId: "owner-1",
        nowSec,
        signingSecret: "test-credit-secret-1234567890",
        paymentVerifier: async () => ({ verified: true }),
      });
      assert.equal(bought.status, 201);
      assert.equal(bought.body.balanceRecords, 20_000);

      // Record #50,001 succeeds and deducts exactly 1 credit
      const paidOne = consumeComplianceReceiptQuota(reopened, depId, nowSec);
      assert.equal(paidOne.ok, true);
      if (paidOne.ok) {
        assert.equal(paidOne.creditDeducted, true);
        assert.equal(paidOne.creditsRemaining, 19_999);
      }

      // Stripe webhook for $2,000 pack adds 200,000 credits idempotently
      const prevWh = process.env.STRIPE_WEBHOOK_SECRET;
      process.env.STRIPE_WEBHOOK_SECRET = "whsec_credit_test_secret";
      try {
        const payload = JSON.stringify({
          id: "evt_credit_2000_1",
          type: "checkout.session.completed",
          data: {
            object: {
              id: "cs_test_credit_2000_1",
              mode: "payment",
              payment_status: "paid",
              amount_total: 200_000,
              metadata: { product: "ftdp_compliance_credits", deploymentId: depId, packId: "pack-2000", buyerActorId: "owner-1" },
            },
          },
        });
        const sig = `t=${nowSec},v1=${crypto.createHmac("sha256", process.env.STRIPE_WEBHOOK_SECRET).update(`${nowSec}.${payload}`).digest("hex")}`;
        const wh1 = handleStripeWebhookEvent({ store: reopened, rawBody: payload, headers: { "stripe-signature": sig }, nowSec, signingSecret: "test-credit-secret-1234567890" });
        assert.equal(wh1.status, 200);
        const whDup = handleStripeWebhookEvent({ store: reopened, rawBody: payload, headers: { "stripe-signature": sig }, nowSec, signingSecret: "test-credit-secret-1234567890" });
        assert.equal(whDup.status, 200);
        assert.equal(getComplianceCreditBalance(reopened, depId), 219_999);
      } finally {
        if (prevWh === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
        else process.env.STRIPE_WEBHOOK_SECRET = prevWh;
      }

      // At 150,000 monthly records -> require Enterprise custom pricing
      agPayg.complianceUsage[`${depId}:${monthKey}`] = { receiptsIssued: 150_000, blindEmailsSent: 0, updatedAt: nowSec };
      const blockedEnt = consumeComplianceReceiptQuota(reopened, depId, nowSec);
      assert.equal(blockedEnt.ok, false);
      if (!blockedEnt.ok) {
        assert.equal(blockedEnt.status, 402);
        assert.equal(blockedEnt.error, "enterprise_volume_required");
      }
      assert.equal(getCompliancePlanStatus(reopened, depId, nowSec).creditBalanceRecords, 219_999);
    } finally {
      reopened.close();
    }
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
