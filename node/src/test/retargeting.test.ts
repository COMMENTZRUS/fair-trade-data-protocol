import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { createFtdpServer } from "../server";
import { FtdpStore } from "../store";
import { currentIsoWeekBucket } from "../agentic/retargeting";

test("Web3 Retargeting Suite: signed Ed25519 offers, k>=20 cohorts, ZK nullifier caps & blind follows", async () => {
  const store = new FtdpStore();
  const srv = createFtdpServer({
    store,
    apiKey: "retarget-op-key",
    jwtSecret: "retarget-jwt-secret",
  });
  const call = (
    method: string,
    path: string,
    headers: Record<string, string> = {},
    body?: unknown
  ) =>
    srv.handleRequest(
      method,
      path,
      { host: "api.fairtradedata.org", ...(body ? { "content-type": "application/json" } : {}), ...headers },
      body ? JSON.stringify(body) : "",
      "127.0.0.1"
    );

  // 1. Public config exposes Ed25519 signing pubkey & zero-cookie/zero-pixel guarantees
  const cfgRes = await call("GET", "/v1/retargeting/config");
  assert.equal(cfgRes.status, 200);
  const cfg = JSON.parse(cfgRes.body);
  assert.equal(cfg.signingAlgorithm, "Ed25519");
  assert.equal(cfg.cohortKThreshold, 20);
  assert.equal(cfg.zeroPii, true);
  assert.equal(cfg.zeroCookies, true);
  assert.equal(cfg.zeroPixels, true);
  assert.match(cfg.catalogPubkeyHex, /^[0-9a-f]{64}$/);

  // 2. Offer publishing requires auth and enforces https-only non-private CTA URLs & zero-PII
  const unauthOffer = await call("POST", "/v1/retargeting/offers", {}, {
    sponsorName: "Trail Co",
    topic: "trail-running",
    headline: "20% off",
    bodyText: "Trail shoe deal",
    ctaUrl: "https://example.com/deal",
  });
  assert.equal(unauthOffer.status, 401);

  const badUrlOffer = await call(
    "POST",
    "/v1/retargeting/offers",
    { "x-ftdp-api-key": "retarget-op-key" },
    {
      sponsorName: "Trail Co",
      topic: "trail-running",
      headline: "Bad link",
      bodyText: "Nope",
      ctaUrl: "javascript:alert(1)",
    }
  );
  assert.equal(badUrlOffer.status, 400);

  const createOffer = await call(
    "POST",
    "/v1/retargeting/offers",
    { "x-ftdp-api-key": "retarget-op-key" },
    {
      sponsorName: "Trail Co",
      unionId: "ftdp-panorama-behavioral-ad-union",
      domain: "trailco.example",
      topic: "trail-running",
      intentStages: ["comparison", "cart"],
      headline: "Free gait kit on trail shoes",
      bodyText: "Zero tracking pixels — claim inside Quiet OfferBox.",
      offerUsdc: 2.5,
      ctaUrl: "https://trailco.example/offer",
      maxImpressionsPerWeek: 2,
      ttlHours: 72,
    }
  );
  assert.equal(createOffer.status, 201);
  const { offer } = JSON.parse(createOffer.body);
  assert.match(offer.offerId, /^rto_/);
  assert.equal(offer.catalogPubkeyHex, cfg.catalogPubkeyHex);

  // Verify real Ed25519 signature over canonicalPayload
  const spkiPrefix = Buffer.from("302a300506032b6570032100", "hex");
  const pubKeyObj = crypto.createPublicKey({
    key: Buffer.concat([spkiPrefix, Buffer.from(cfg.catalogPubkeyHex, "hex")]),
    format: "der",
    type: "spki",
  });
  const sigValid = crypto.verify(
    null,
    Buffer.from(offer.canonicalPayload, "utf8"),
    pubKeyObj,
    Buffer.from(offer.catalogSignatureHex, "hex")
  );
  assert.equal(sigValid, true, "Offer catalog Ed25519 signature must verify");

  // Public catalog GET omits ownerKey & supports Chrome extension CORS
  const listRes = await call("GET", "/v1/retargeting/offers?topic=trail-running", {
    origin: "chrome-extension://mmdppfbldaimlmajdhfblcbghnfadplf",
  });
  assert.equal(listRes.status, 200);
  const listBody = JSON.parse(listRes.body);
  assert.equal(listBody.offers.length, 1);
  assert.equal(listBody.offers[0].ownerKey, undefined);

  // 3. ZK frequency-cap nullifiers enforce maxImpressionsPerWeek=2 & deduplicate conversions
  const week = currentIsoWeekBucket(Math.floor(Date.now() / 1000));
  const nullifier = "0x" + "ab".repeat(32);
  const imp1 = await call("POST", "/v1/retargeting/nullifiers", {}, {
    offerId: offer.offerId,
    epochWeek: week,
    nullifierHash: nullifier,
    eventType: "impression",
  });
  assert.equal(imp1.status, 200);
  const imp2 = await call("POST", "/v1/retargeting/nullifiers", {}, {
    offerId: offer.offerId,
    epochWeek: week,
    nullifierHash: nullifier,
    eventType: "impression",
  });
  assert.equal(imp2.status, 200);
  const imp3 = await call("POST", "/v1/retargeting/nullifiers", {}, {
    offerId: offer.offerId,
    epochWeek: week,
    nullifierHash: nullifier,
    eventType: "impression",
  });
  assert.equal(imp3.status, 429);
  assert.equal(JSON.parse(imp3.body).error, "frequency_cap_exceeded");

  const conv1 = await call("POST", "/v1/retargeting/nullifiers", {}, {
    offerId: offer.offerId,
    epochWeek: week,
    nullifierHash: nullifier,
    eventType: "conversion",
  });
  assert.equal(conv1.status, 200);
  assert.equal(JSON.parse(conv1.body).deduplicated, false);
  const conv2 = await call("POST", "/v1/retargeting/nullifiers", {}, {
    offerId: offer.offerId,
    epochWeek: week,
    nullifierHash: nullifier,
    eventType: "conversion",
  });
  assert.equal(conv2.status, 200);
  assert.equal(JSON.parse(conv2.body).deduplicated, true);

  // Public metrics suppressed below k=20; operator receives exact aggregate counts
  const pubMetrics = await call("GET", `/v1/retargeting/offers/${offer.offerId}/metrics`);
  assert.equal(pubMetrics.status, 200);
  assert.equal(JSON.parse(pubMetrics.body).suppressed, true);

  const opMetrics = await call("GET", `/v1/retargeting/offers/${offer.offerId}/metrics`, {
    "x-ftdp-api-key": "retarget-op-key",
  });
  assert.equal(opMetrics.status, 200);
  const m = JSON.parse(opMetrics.body);
  assert.equal(m.impressions, 2);
  assert.equal(m.conversions, 1);
  assert.equal(m.capRejections, 1);
  assert.equal(m.zeroPixels, true);

  // 4. k>=20 rotating cohorts suppress sparse buckets
  const cohortRes = await call("GET", "/v1/retargeting/cohorts");
  assert.equal(cohortRes.status, 200);
  const cJson = JSON.parse(cohortRes.body);
  assert.equal(cJson.kThreshold, 20);
  assert.equal(cJson.mechanism, "discrete-gaussian-zcdp");
  assert.equal(cJson.zeroPii, true);

  // 5. Blind domain follow + merchant drop + instant timing-safe kill switch
  const followHash = "0x" + "cd".repeat(32);
  const followRes = await call("POST", "/v1/retargeting/follows", {}, {
    domain: "trailco.example",
    followHash,
    alertTypes: ["restock", "price_drop"],
  });
  assert.equal(followRes.status, 201);
  const fData = JSON.parse(followRes.body);
  assert.equal(fData.emailStored, false);

  const dropRes = await call(
    "POST",
    "/v1/retargeting/drops",
    { "x-ftdp-api-key": "retarget-op-key" },
    {
      domain: "trailco.example",
      alertType: "restock",
      headline: "Size 10 back in stock",
      bodyText: "Zero email sent — private OfferBox alert.",
      offerUsdc: 0,
      ctaUrl: "https://trailco.example/size10",
    }
  );
  assert.equal(dropRes.status, 201);
  assert.equal(JSON.parse(dropRes.body).blindFollowersReached, 1);
  assert.equal(JSON.parse(dropRes.body).emailsExposed, 0);

  const pollDrops = await call("GET", `/v1/retargeting/drops?followHashes=${followHash}`);
  assert.equal(pollDrops.status, 200);
  assert.equal(JSON.parse(pollDrops.body).count, 1);

  // Wrong revokeSecret rejected
  const badRevoke = await call("DELETE", `/v1/retargeting/follows/${fData.followId}`, {
    "x-ftdp-revoke-secret": "wrong",
  });
  assert.equal(badRevoke.status, 403);

  // Valid revokeSecret kills subscription immediately
  const okRevoke = await call("DELETE", `/v1/retargeting/follows/${fData.followId}`, {
    "x-ftdp-revoke-secret": fData.revokeSecret,
  });
  assert.equal(okRevoke.status, 200);

  const pollAfterRevoke = await call("GET", `/v1/retargeting/drops?followHashes=${followHash}`);
  assert.equal(pollAfterRevoke.status, 200);
  assert.equal(JSON.parse(pollAfterRevoke.body).count, 0);
});
