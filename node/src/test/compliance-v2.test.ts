import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { createFtdpServer } from "../server";
import { FtdpStore } from "../store";
import { signJwt } from "../auth";
import { ensureAgenticState } from "../agentic/agenticStore";
import { ingestForceRevoke, prepareForceRevokePayload } from "../agentic/forceRevoke";
import { issueLivingHistorySyncKey } from "../agentic/livingHistory";
import { verifyWebhookSignature } from "../agentic/webhooks";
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

test("Compliance v2: TCPA/SMS, Send-Gate, Zapier/Suppression, Plugins, Blind Relay, OfferBox, Opt-In History & Webhooks", async () => {
  const store = new FtdpStore();
  ensureAgenticState(store);
  const jwtSecret = "compliance-v2-jwt-secret-12345678901234567890";
  const apiKey = "compliance-v2-admin-key";
  const nowSec = 1_750_600_000;
  let currentNowSec = nowSec;
  const depId = "dep_cmp_v2";
  const writeToken = "wt_cmp_v2_secret_token_987654321";
  const ownerPrivyId = "did:privy:owner_cmp_v2";
  const ownerWallet = "0x5555555555555555555555555555555555555555";

  store.state.deployments[depId] = {
    id: depId,
    organizationId: "org_cmp_v2",
    name: "Acme Commerce",
    adminAddress: ownerWallet,
    ownerEmail: "owner@acme.example",
    ownerPrivyId,
    flags: [],
    createdAt: nowSec,
  } as any;
  store.setDeploymentWriteToken(
    depId,
    crypto.createHash("sha256").update(writeToken, "utf8").digest("hex")
  );

  const deliveredWebhooks: Array<{ event: string; bodyJson: string; sig: string; ts: number }> = [];
  const deliveredRelayPayloads: Array<Record<string, unknown>> = [];
  const prevRelayUrl = process.env.FTDP_BLIND_EMAIL_WEBHOOK_URL;
  const prevRelaySecret = process.env.FTDP_BLIND_EMAIL_WEBHOOK_SECRET;
  process.env.FTDP_BLIND_EMAIL_WEBHOOK_URL = "https://relay.example.org/ftdp-blind";
  process.env.FTDP_BLIND_EMAIL_WEBHOOK_SECRET = "relay_hmac_test_secret_123456";

  const mockOutboundOpts = {
    lookupAll: async () => [{ address: "93.184.216.34", family: 4 as const }],
    fetchImpl: (async (url: string | URL, init?: RequestInit) => {
      const target = String(url);
      const rawBody = typeof init?.body === "string" ? init.body : "";
      if (target.includes("relay.example.org")) {
        const hdrs = new Headers(init?.headers);
        assert.match(hdrs.get("x-ftdp-signature") || "", /^sha256=[0-9a-f]{64}$/);
        deliveredRelayPayloads.push(JSON.parse(rawBody) as Record<string, unknown>);
        return new Response(JSON.stringify({ accepted: true }), { status: 202 });
      }
      const parsed = JSON.parse(rawBody) as { event: string };
      const headers = new Headers(init?.headers);
      deliveredWebhooks.push({
        event: parsed.event,
        bodyJson: rawBody,
        sig: headers.get("x-ftdp-signature") || "",
        ts: Number(headers.get("x-ftdp-timestamp") || "0"),
      });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch,
  };

  try {
    const srv = createFtdpServer({
      store,
      apiKey,
      jwtSecret,
      piiCrypto: new PiiEnvelopeCrypto("compliance-v2-pii-master-key-32-bytes!"),
      nowSec: () => currentNowSec,
      outboundFetchOpts: mockOutboundOpts,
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
    const webhookSecret = "whsec_compliance_v2_test_secret_1234";

    // Subscribe signed webhook to all 3 compliance events
    const whRes = await srv.fetchImpl("http://ftdp.local/v1/webhooks", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-ftdp-api-key": apiKey },
      body: JSON.stringify({
        url: "https://hooks.example.org/ftdp-compliance",
        secret: webhookSecret,
        events: ["compliance.opt_in_recorded", "compliance.revoked", "compliance.blind_campaign_sent"],
      }),
    });
    assert.equal(whRes.status, 201);

    // 1. Record email + E.164 SMS/TCPA opt-ins
    const aliceEmailHash = sha256Prefixed(`${depId}:contact:alice@acme.example`);
    const bobPhoneHash = sha256Prefixed(`${depId}:phone:+14155550199`);
    const carlaPhoneHash = sha256Prefixed(`${depId}:phone:+14155550188`);

    const rAlice = await srv.fetchImpl("http://ftdp.local/v1/compliance/opt-ins", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerJwt}` },
      body: JSON.stringify({
        deploymentId: depId,
        subjectHash: aliceEmailHash,
        purposes: ["marketing_email", "surveys"],
        jurisdiction: "GDPR",
        channel: "email",
        listSlug: "vip-buyers",
        contactPayload: { email: "alice@acme.example", name: "Alice" },
      }),
    });
    assert.equal(rAlice.status, 201);

    const rBob = await srv.fetchImpl("http://ftdp.local/v1/compliance/opt-ins", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-ftdp-write-token": writeToken },
      body: JSON.stringify({
        deploymentId: depId,
        subjectHash: bobPhoneHash,
        purposes: ["marketing_sms", "voice_call"],
        jurisdiction: "TCPA",
        channel: "sms",
        quietHoursTimezone: "America/New_York",
        reassignedNumberCheckedAt: "2026-12-20T12:00:00Z",
        listSlug: "sms-alerts",
        phone: "(415) 555-0199",
      }),
    });
    assert.equal(rBob.status, 201);
    const jBob = (await rBob.json()) as { consent: { channel: string; jurisdiction: string; snippetVersion: string } };
    assert.equal(jBob.consent.channel, "sms");
    assert.equal(jBob.consent.jurisdiction, "TCPA");

    const rCarla = await srv.fetchImpl("http://ftdp.local/v1/compliance/opt-ins", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerJwt}` },
      body: JSON.stringify({
        deploymentId: depId,
        subjectHash: carlaPhoneHash,
        purposes: ["transactional_sms"],
        jurisdiction: "TCPA",
        channel: "sms",
        listSlug: "sms-alerts",
        phone: "+14155550188",
      }),
    });
    assert.equal(rCarla.status, 201);

    // Revoke Carla's number via reassigned_number reason
    const revCarla = await srv.fetchImpl("http://ftdp.local/v1/compliance/revocations", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-ftdp-write-token": writeToken },
      body: JSON.stringify({
        deploymentId: depId,
        phone: "+1 (415) 555-0188",
        jurisdiction: "TCPA",
        reason: "reassigned_number",
      }),
    });
    assert.equal(revCarla.status, 200);

    // 2. Smart Contact List exports: zapier & suppression (Open-Loop Blacklist)
    const zapRes = await srv.fetchImpl(
      `http://ftdp.local/v1/compliance/deployments/${depId}/smart-contacts?format=zapier`,
      { headers: { Authorization: `Bearer ${ownerJwt}` } }
    );
    assert.equal(zapRes.status, 200);
    const zapJson = (await zapRes.json()) as { format: string; items: unknown[]; excludedRevokedCount: number };
    assert.equal(zapJson.format, "zapier");
    assert.equal(zapJson.items.length, 2);
    assert.equal(zapJson.excludedRevokedCount, 1);

    const supRes = await srv.fetchImpl(
      `http://ftdp.local/v1/compliance/deployments/${depId}/smart-contacts?format=suppression`,
      { headers: { Authorization: `Bearer ${ownerJwt}` } }
    );
    assert.equal(supRes.status, 200);
    const supJson = (await supRes.json()) as {
      format: string;
      mode: string;
      suppressed: Array<{ subjectHash: string; revokedReason: string }>;
    };
    assert.equal(supJson.format, "suppression");
    assert.equal(supJson.mode, "open_loop_blacklist");
    assert.equal(supJson.suppressed.length, 1);
    assert.equal(supJson.suppressed[0].subjectHash, carlaPhoneHash);
    assert.equal(supJson.suppressed[0].revokedReason, "reassigned_number");

    // 3. Send-Gate (`POST /v1/compliance/check`)
    const unauthCheck = await srv.fetchImpl("http://ftdp.local/v1/compliance/check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deploymentId: depId, subjectHashes: [aliceEmailHash] }),
    });
    assert.equal(unauthCheck.status, 401);

    const unknownHash = sha256Prefixed(`${depId}:contact:unknown@acme.example`);
    const sol = makeSolanaEd25519Keypair();
    const forceRevokedHash = sha256Prefixed(`${depId}:contact:forced@acme.example`);
    const prep = prepareForceRevokePayload({
      unionId: "*",
      userSolanaPubkey: sol.pubkeyBase58,
      consentHash: forceRevokedHash,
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

    // Closed-loop whitelist
    const wlRes = await srv.fetchImpl("http://ftdp.local/v1/compliance/check", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-ftdp-write-token": writeToken },
      body: JSON.stringify({
        deploymentId: depId,
        mode: "whitelist",
        purpose: "marketing_email",
        subjectHashes: [aliceEmailHash, unknownHash, carlaPhoneHash, forceRevokedHash],
      }),
    });
    assert.equal(wlRes.status, 200);
    const wl = (await wlRes.json()) as {
      allowedCount: number;
      blockedCount: number;
      results: Array<{ subjectHash: string; decision: string; reason: string }>;
    };
    assert.equal(wl.allowedCount, 1);
    assert.equal(wl.blockedCount, 3);
    assert.equal(wl.results[0].decision, "allow");
    assert.equal(wl.results[1].reason, "no_opt_in_proof");
    assert.equal(wl.results[2].reason, "reassigned_number");
    assert.equal(wl.results[3].reason, "solana_force_revoked");

    // Open-loop blacklist
    const blRes = await srv.fetchImpl("http://ftdp.local/v1/compliance/check", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-ftdp-write-token": writeToken },
      body: JSON.stringify({
        deploymentId: depId,
        mode: "blacklist",
        purpose: "marketing_email",
        subjectHashes: [unknownHash, carlaPhoneHash, forceRevokedHash],
      }),
    });
    assert.equal(blRes.status, 200);
    const bl = (await blRes.json()) as { allowedCount: number; blockedCount: number };
    assert.equal(bl.allowedCount, 1);
    assert.equal(bl.blockedCount, 2);

    // TCPA quiet hours: enforced against Bob's stored America/New_York timezone (22:00 EDT blocked, 14:00 EDT allowed)
    currentNowSec = Math.floor(Date.parse("2025-06-23T02:00:00Z") / 1000); // 22:00 EDT
    const quietBlockRes = await srv.fetchImpl("http://ftdp.local/v1/compliance/check", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-ftdp-write-token": writeToken },
      body: JSON.stringify({
        deploymentId: depId,
        mode: "whitelist",
        purpose: "marketing_sms",
        recipientHour: 14, // caller cannot override stored recipient timezone
        subjectHashes: [bobPhoneHash],
      }),
    });
    const quietBlock = (await quietBlockRes.json()) as { results: Array<{ decision: string; reason: string }> };
    assert.equal(quietBlock.results[0].decision, "block");
    assert.equal(quietBlock.results[0].reason, "tcpa_quiet_hours");

    currentNowSec = Math.floor(Date.parse("2025-06-22T18:00:00Z") / 1000); // 14:00 EDT
    const quietAllowRes = await srv.fetchImpl("http://ftdp.local/v1/compliance/check", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-ftdp-write-token": writeToken },
      body: JSON.stringify({
        deploymentId: depId,
        mode: "whitelist",
        purpose: "marketing_sms",
        recipientHour: 22,
        subjectHashes: [bobPhoneHash],
      }),
    });
    const quietAllow = (await quietAllowRes.json()) as { results: Array<{ decision: string; reason: string }> };
    assert.equal(quietAllow.results[0].decision, "allow");
    assert.equal(quietAllow.results[0].reason, "verified_opt_in");
    currentNowSec = nowSec;

    // 4. Turnkey plugin blueprints endpoint
    const pluginsRes = await srv.fetchImpl(
      `http://ftdp.local/v1/compliance/deployments/${depId}/plugins`,
      { headers: { Authorization: `Bearer ${ownerJwt}` } }
    );
    assert.equal(pluginsRes.status, 200);
    const plugins = (await pluginsRes.json()) as { plugins: Array<{ id: string }> };
    const pluginIds = plugins.plugins.map((p) => p.id);
    for (const reqId of ["hubspot", "klaviyo", "mailchimp", "zapier", "sendgrid", "twilio", "shopify", "wordpress"]) {
      assert.ok(pluginIds.includes(reqId), `Missing plugin blueprint: ${reqId}`);
    }

    // 5. Blind Email Relay & Quiet OfferBox
    // Free tier rejects managed blind_email relay with 402; activating Growth unlocks 5,000/mo relay sends.
    const freeBlockedRes = await srv.fetchImpl("http://ftdp.local/v1/compliance/blind-campaigns", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerJwt}` },
      body: JSON.stringify({
        deploymentId: depId,
        listSlug: "vip-buyers",
        purpose: "marketing_email",
        kind: "blind_email",
        sponsorName: "Acme Outdoor",
        subject: "Free tier check",
        bodyText: "Should require Growth or Enterprise plan.",
      }),
    });
    assert.equal(freeBlockedRes.status, 402);

    const agCmp = ensureAgenticState(store);
    if (!agCmp.complianceSubscriptions) agCmp.complianceSubscriptions = {};
    agCmp.complianceSubscriptions["csub_cmp_v2_growth"] = {
      subscriptionId: "csub_cmp_v2_growth",
      deploymentId: depId,
      planId: "growth-usdc",
      buyerActorId: ownerPrivyId,
      tenantId: ownerPrivyId,
      priceUsdc: 99,
      billingInterval: "month",
      txSignature: "sig_cmp_v2_growth_mock",
      receiptId: "rcpt_cmp_v2_growth_mock",
      status: "active",
      createdAt: nowSec,
      expiresAt: nowSec + 30 * 86_400,
      paymentRail: "usdc",
    };

    const badPiiCampaign = await srv.fetchImpl("http://ftdp.local/v1/compliance/blind-campaigns", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerJwt}` },
      body: JSON.stringify({
        deploymentId: depId,
        purpose: "marketing_email",
        sponsorName: "Acme",
        subject: "Contact alice@acme.example",
        bodyText: "Hello",
      }),
    });
    assert.equal(badPiiCampaign.status, 400);

    const badCredsCtaCampaign = await srv.fetchImpl("http://ftdp.local/v1/compliance/blind-campaigns", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerJwt}` },
      body: JSON.stringify({
        deploymentId: depId,
        listSlug: "vip-buyers",
        purpose: "marketing_email",
        sponsorName: "Acme",
        subject: "Winter Offer",
        bodyText: "Zero PII body.",
        ctaUrl: "https://user:pass@acme.example/winter",
      }),
    });
    assert.equal(badCredsCtaCampaign.status, 400);

    const bcmpRes = await srv.fetchImpl("http://ftdp.local/v1/compliance/blind-campaigns", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerJwt}` },
      body: JSON.stringify({
        deploymentId: depId,
        listSlug: "vip-buyers",
        purpose: "marketing_email",
        kind: "blind_email",
        sponsorName: "Acme Outdoor",
        subject: "Early Winter Gear Offer",
        bodyText: "Enjoy 20% off your next order without sharing your email.",
        ctaUrl: "https://acme.example/winter",
        offerUsdc: 2.5,
      }),
    });
    assert.equal(bcmpRes.status, 201);
    const bcmpText = await bcmpRes.text();
    assert.ok(!bcmpText.includes("alice@acme.example"), "Sender response must never leak recipient email");
    const bcmp = JSON.parse(bcmpText) as {
      campaign: {
        campaignId: string;
        recipientCount: number;
        deliveredViaRelay: number;
        emailsExposedToSender: number;
      };
    };
    assert.equal(bcmp.campaign.recipientCount, 1);
    assert.equal(bcmp.campaign.deliveredViaRelay, 1);
    assert.equal(bcmp.campaign.emailsExposedToSender, 0);
    assert.equal(deliveredRelayPayloads.length, 1);
    assert.equal((deliveredRelayPayloads[0].messages as Array<{ to: string }>)[0].to, "alice@acme.example");

    const listBcmpRes = await srv.fetchImpl(
      `http://ftdp.local/v1/compliance/deployments/${depId}/blind-campaigns`,
      { headers: { Authorization: `Bearer ${ownerJwt}` } }
    );
    assert.equal(listBcmpRes.status, 200);
    assert.ok(!(await listBcmpRes.text()).includes("alice@acme.example"));

    // 6. Cross-site Opt-In History & Quiet OfferBox (auth required!)
    const unauthHist = await srv.fetchImpl(
      `http://ftdp.local/v1/compliance/my-opt-ins?subjectHashes=${aliceEmailHash}`
    );
    assert.equal(unauthHist.status, 401);

    const unauthOffer = await srv.fetchImpl(
      `http://ftdp.local/v1/compliance/offerbox?subjectHashes=${aliceEmailHash}`
    );
    assert.equal(unauthOffer.status, 401);

    const { syncKey } = issueLivingHistorySyncKey(store, ownerPrivyId, nowSec);
    // Write-only Living History sync keys must NOT read or mutate compliance opt-in history or OfferBox
    const syncHistDenied = await srv.fetchImpl(
      `http://ftdp.local/v1/compliance/my-opt-ins?subjectHashes=${aliceEmailHash},${carlaPhoneHash}`,
      { headers: { "x-living-history-key": syncKey } }
    );
    assert.equal(syncHistDenied.status, 401);

    const histRes = await srv.fetchImpl(
      `http://ftdp.local/v1/compliance/my-opt-ins?subjectHashes=${aliceEmailHash},${carlaPhoneHash}`,
      { headers: { Authorization: `Bearer ${ownerJwt}` } }
    );
    assert.equal(histRes.status, 200);
    const hist = (await histRes.json()) as { count: number; items: Array<{ status: string }> };
    assert.equal(hist.count, 2);
    assert.ok(hist.items.some((i) => i.status === "active"));
    assert.ok(hist.items.some((i) => i.status === "revoked"));

    const offerRes = await srv.fetchImpl(
      `http://ftdp.local/v1/compliance/offerbox?subjectHashes=${aliceEmailHash}`,
      { headers: { Authorization: `Bearer ${ownerJwt}` } }
    );
    assert.equal(offerRes.status, 200);
    const offers = (await offerRes.json()) as {
      count: number;
      senderSawYourEmail: boolean;
      offers: Array<{ campaignId: string }>;
    };
    assert.equal(offers.count, 1);
    assert.equal(offers.senderSawYourEmail, false);
    assert.equal(offers.offers[0].campaignId, bcmp.campaign.campaignId);

    const dismissRes = await srv.fetchImpl(
      `http://ftdp.local/v1/compliance/offerbox/${bcmp.campaign.campaignId}/dismiss`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerJwt}` },
        body: JSON.stringify({ subjectHash: aliceEmailHash }),
      }
    );
    assert.equal(dismissRes.status, 200);

    const offerAfterRes = await srv.fetchImpl(
      `http://ftdp.local/v1/compliance/offerbox?subjectHashes=${aliceEmailHash}`,
      { headers: { Authorization: `Bearer ${ownerJwt}` } }
    );
    assert.equal(((await offerAfterRes.json()) as { count: number }).count, 0);

    // 7. Signed webhook delivery verified & zero raw PII leaked
    const optInHook = deliveredWebhooks.find((w) => w.event === "compliance.opt_in_recorded");
    const revokeHook = deliveredWebhooks.find((w) => w.event === "compliance.revoked");
    const blindHook = deliveredWebhooks.find((w) => w.event === "compliance.blind_campaign_sent");
    assert.ok(optInHook && revokeHook && blindHook, "Expected all 3 compliance webhook events to fire");
    for (const wh of [optInHook!, revokeHook!, blindHook!]) {
      assert.equal(verifyWebhookSignature(webhookSecret, wh.ts, wh.bodyJson, wh.sig), true);
      assert.ok(!wh.bodyJson.includes("alice@acme.example"));
      assert.ok(!wh.bodyJson.includes("4155550199"));
      assert.ok(!wh.bodyJson.includes("4155550188"));
    }
  } finally {
    if (prevRelayUrl === undefined) delete process.env.FTDP_BLIND_EMAIL_WEBHOOK_URL;
    else process.env.FTDP_BLIND_EMAIL_WEBHOOK_URL = prevRelayUrl;
    if (prevRelaySecret === undefined) delete process.env.FTDP_BLIND_EMAIL_WEBHOOK_SECRET;
    else process.env.FTDP_BLIND_EMAIL_WEBHOOK_SECRET = prevRelaySecret;
  }
});
