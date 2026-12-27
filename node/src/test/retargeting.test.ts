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

  // 3. ZK frequency-cap nullifiers require auth, enforce maxImpressionsPerWeek=2 & deduplicate conversions
  const week = currentIsoWeekBucket(Math.floor(Date.now() / 1000));
  const nullifier = "0x" + "ab".repeat(32);
  const unauthNullifier = await call("POST", "/v1/retargeting/nullifiers", {}, {
    offerId: offer.offerId,
    epochWeek: week,
    nullifierHash: nullifier,
    eventType: "impression",
  });
  assert.equal(unauthNullifier.status, 401);

  const opAuth = { "x-ftdp-api-key": "retarget-op-key" };
  const imp1 = await call("POST", "/v1/retargeting/nullifiers", opAuth, {
    offerId: offer.offerId,
    epochWeek: week,
    nullifierHash: nullifier,
    eventType: "impression",
  });
  assert.equal(imp1.status, 200);
  const imp2 = await call("POST", "/v1/retargeting/nullifiers", opAuth, {
    offerId: offer.offerId,
    epochWeek: week,
    nullifierHash: nullifier,
    eventType: "impression",
  });
  assert.equal(imp2.status, 200);
  const imp3 = await call("POST", "/v1/retargeting/nullifiers", opAuth, {
    offerId: offer.offerId,
    epochWeek: week,
    nullifierHash: nullifier,
    eventType: "impression",
  });
  assert.equal(imp3.status, 429);
  assert.equal(JSON.parse(imp3.body).error, "frequency_cap_exceeded");

  const conv1 = await call("POST", "/v1/retargeting/nullifiers", opAuth, {
    offerId: offer.offerId,
    epochWeek: week,
    nullifierHash: nullifier,
    eventType: "conversion",
  });
  assert.equal(conv1.status, 200);
  assert.equal(JSON.parse(conv1.body).deduplicated, false);
  const conv2 = await call("POST", "/v1/retargeting/nullifiers", opAuth, {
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
  // Below k=20 threshold, exact follower reach is suppressed (noised/0)
  assert.equal(JSON.parse(dropRes.body).blindFollowersReached, 0);
  assert.equal(JSON.parse(dropRes.body).blindFollowersSuppressed, true);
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

  // 6. Cross-Merchant "Warm Category" Abandonment Pools (auth required; rejects SKU/PII; k>=20 DP pool)
  const unauthAbandon = await call("POST", "/v1/retargeting/abandonments", {}, {
    merchantId: "trailco.example",
    category: "trail-running",
    stage: "cart",
    count: 1,
  });
  assert.equal(unauthAbandon.status, 401);

  const badAbandon = await call("POST", "/v1/retargeting/abandonments", opAuth, {
    merchantId: "trailco.example",
    category: "trail-running",
    stage: "cart",
    sku: "SHOE-123",
  });
  assert.equal(badAbandon.status, 400);

  for (let i = 0; i < 22; i++) {
    const abRes = await call("POST", "/v1/retargeting/abandonments", opAuth, {
      merchantId: `merchant-${i}.example`,
      category: "trail-running",
      stage: "cart",
      count: 1,
    });
    assert.equal(abRes.status, 201);
  }
  const poolsRes = await call("GET", "/v1/retargeting/abandonments?category=trail-running");
  assert.equal(poolsRes.status, 200);
  const poolsJson = JSON.parse(poolsRes.body);
  assert.equal(poolsJson.kThreshold, 20);
  assert.equal(poolsJson.pools.length, 1);
  assert.equal(poolsJson.pools[0].kSatisfied, true);
  assert.equal(poolsJson.pools[0].merchantCount, 22);

  // 7. Lookalike Cohort Seed Exchange (seed >=20 distinct contributors directly since warm pools stay isolated from ag.signals)
  for (let i = 1; i <= 22; i++) {
    const nodeId = `node_ee${i.toString(16).padStart(14, "0")}`;
    const unionIds = ["ftdp-panorama-behavioral-ad-union"];
    const items = [{ topic: "trail-running", count: 2, intentChannel: "shopping", intentStage: "comparison" }];
    const batchCommitment = `0x${crypto
      .createHash("sha256")
      .update(JSON.stringify({ nodeId, unionIds, items }), "utf8")
      .digest("hex")}`;
    const seedRes = await srv.handleRequest(
      "POST",
      "/v1/passport/batch-signals",
      { host: "api.fairtradedata.org", "content-type": "application/json" },
      JSON.stringify({
        nodeId,
        unionId: unionIds[0],
        unionIds,
        batchCommitment,
        consentGranted: true,
        piiFields: 0,
        extensionVersion: "3.11.0",
        privacyMode: "standard",
        items,
      }),
      `198.51.100.${i}`
    );
    assert.equal(seedRes.status, 201, `Lookalike seed ${i} failed: ${seedRes.body}`);
  }

  const lookalikeRes = await call(
    "POST",
    "/v1/retargeting/lookalikes",
    { "x-ftdp-api-key": "retarget-op-key" },
    {
      unionId: "ftdp-panorama-behavioral-ad-union",
      seedCohorts: [{ topic: "trail-running", intentStage: "cart", weight: 2 }],
      seedKeyHashes: ["0x" + "11".repeat(32), "0x" + "22".repeat(32)],
      topK: 5,
    }
  );
  assert.equal(lookalikeRes.status, 200);
  const lk = JSON.parse(lookalikeRes.body);
  assert.equal(lk.zeroPii, true);
  assert.equal(lk.rawSeedsStored, false);
  assert.equal(lk.seedKeyHashesConsumed, 2);
  assert.match(lk.receiptHash, /^0x[0-9a-f]{64}$/);
  assert.ok(lk.cohorts.length >= 1 && lk.cohorts[0].topic === "trail-running");

  // 8. Suppression-Only "Already Bought" Blind Filter
  const supHash = "0x" + "ef".repeat(32);
  const supPost = await call(
    "POST",
    "/v1/retargeting/suppressions",
    { "x-ftdp-api-key": "retarget-op-key" },
    {
      offerId: offer.offerId,
      suppressedHashes: [supHash],
      ttlHours: 168,
    }
  );
  assert.equal(supPost.status, 201);
  const unauthSupGet = await call("GET", `/v1/retargeting/suppressions?offerId=${offer.offerId}`);
  assert.equal(unauthSupGet.status, 401);
  const supGet = await call("GET", `/v1/retargeting/suppressions?offerId=${offer.offerId}`, opAuth);
  assert.equal(supGet.status, 200);
  assert.ok(JSON.parse(supGet.body).suppressedHashes.includes(supHash));

  // 9. Panorama First-Party Context-Slot Auction + Verified Human Attention Tiers
  const slotRes = await call(
    "GET",
    `/v1/retargeting/context-slot?topic=trail-running&cohortPass=trail-running:comparison:${week}&dwellSeconds=220&scrollPct=85&interactions=3`
  );
  assert.equal(slotRes.status, 200);
  const slot = JSON.parse(slotRes.body);
  assert.equal(slot.cookieUsed, false);
  assert.equal(slot.zeroPii, true);
  assert.equal(slot.cohortPassAccepted, true);
  assert.equal(slot.attentionTier, "deep");
  assert.equal(slot.attentionMultiplier, 1.85);
  assert.equal(slot.publisherSplitBps, 9650);
  assert.ok(slot.suggestedCpmFloorUsdc > 1.5);
  assert.equal(slot.topOfferPreview.offerId, offer.offerId);
});

test("Relative regionCohorts: batch-signals, ?region= filter & k>=20 auto-rollup (x402 + cohorts)", async () => {
  const store = new FtdpStore();
  const srv = createFtdpServer({
    store,
    apiKey: "region-op-key",
    jwtSecret: "region-jwt-secret",
    antiReconstructionStrict: true,
  });
  const call = (
    method: string,
    path: string,
    headers: Record<string, string> = {},
    body?: unknown,
    clientIp = "127.0.0.1"
  ) =>
    srv.handleRequest(
      method,
      path,
      { host: "api.fairtradedata.org", ...(body ? { "content-type": "application/json" } : {}), ...headers },
      body ? JSON.stringify(body) : "",
      clientIp
    );

  // 1. Seed 12 distinct US-ET nodes + 12 distinct US-PT nodes (= 24 US total, each subregion < 20!)
  const sendBatch = async (nodeSuffix: string, region: string, clientIp = "127.0.0.1") => {
    const nodeId = `node_${nodeSuffix.padStart(16, "0")}`;
    const unionIds = ["ftdp-panorama-behavioral-ad-union"];
    const items = [{ topic: "clean-energy", count: 2, intentChannel: "shopping", intentStage: "comparison" }];
    const batchCommitment = `0x${crypto
      .createHash("sha256")
      .update(JSON.stringify({ nodeId, unionIds, region, items }), "utf8")
      .digest("hex")}`;
    return call("POST", "/v1/passport/batch-signals", {}, {
      nodeId,
      unionId: unionIds[0],
      unionIds,
      region,
      batchCommitment,
      consentGranted: true,
      piiFields: 0,
      extensionVersion: "3.10.0",
      privacyMode: "standard",
      items,
    }, clientIp);
  };
  for (let i = 1; i <= 12; i++) {
    const r = await sendBatch(`aa${i.toString(16)}`, "US-ET", `198.51.100.${i}`);
    assert.equal(r.status, 201, `US-ET batch ${i} failed: ${r.body}`);
  }
  for (let i = 1; i <= 12; i++) {
    const r = await sendBatch(`bb${i.toString(16)}`, "US-PT", `203.0.113.${i}`);
    assert.equal(r.status, 201, `US-PT batch ${i} failed: ${r.body}`);
  }

  // Reject non-coarse ZIP code on batch-signals
  const badBatch = await sendBatch("cc01", "90210");
  assert.equal(badBatch.status, 400);
  assert.equal(JSON.parse(badBatch.body).error, "pii_forbidden");

  // 2. Retargeting cohorts: ?region=US-ET (<20) auto-rolls up to parent country US (>=20)
  const cohortRes = await call("GET", "/v1/retargeting/cohorts?region=US-ET");
  assert.equal(cohortRes.status, 200);
  const cohortData = JSON.parse(cohortRes.body);
  assert.equal(cohortData.regionFilter.requestedRegion, "US-ET");
  assert.equal(cohortData.regionFilter.resolvedRegion, "US");
  assert.equal(cohortData.regionFilter.regionRolledUp, true);
  assert.equal(cohortData.regionFilter.regionRollupReason, "subregion_below_k_threshold");
  assert.ok(cohortData.cohorts.some((c: { topic: string; region?: string }) => c.topic === "clean-energy" && c.region === "US"));

  // Country below k=20 (FR) rolls up to GLOBAL
  const frRes = await call("GET", "/v1/retargeting/cohorts?region=FR");
  assert.equal(frRes.status, 200);
  const frData = JSON.parse(frRes.body);
  assert.equal(frData.regionFilter.resolvedRegion, "GLOBAL");
  assert.equal(frData.regionFilter.regionRolledUp, true);
  assert.equal(frData.regionFilter.regionRollupReason, "country_below_k_threshold");

  // Reject invalid ?region= on cohorts & x402 sample
  assert.equal((await call("GET", "/v1/retargeting/cohorts?region=90210")).status, 400);
  assert.equal((await call("GET", "/v1/x402/unions/ftdp-panorama-behavioral-ad-union/sample?region=90210")).status, 400);

  // 3. x402 free sample ?region=US-ET rolls up US-ET/US-PT (<20 each) into US (>=20) without leaking subregions
  const sampleRes = await call("GET", "/v1/x402/unions/ftdp-panorama-behavioral-ad-union/sample?region=US-ET");
  assert.equal(sampleRes.status, 200);
  const sample = JSON.parse(sampleRes.body);
  assert.equal(sample.preview.regionFilter.requestedRegion, "US-ET");
  assert.equal(sample.preview.regionFilter.resolvedRegion, "US");
  assert.equal(sample.preview.regionFilter.regionRolledUp, true);
  assert.equal(sample.preview.regionFilter.regionRollupReason, "subregion_below_k_threshold");
  assert.equal(typeof sample.preview.regionCohorts.US, "number", `Expected rolled-up US bucket present (un-suppressed), got ${JSON.stringify(sample.preview.regionCohorts)}`);
  assert.ok(sample.preview.regionCohorts.US >= 0, `Expected non-negative DP-noised US bucket, got ${sample.preview.regionCohorts.US}`);
  assert.equal(sample.preview.regionCohorts["US-ET"], undefined);
  assert.equal(sample.preview.regionCohorts["US-PT"], undefined);

  // 4. Retargeting offers support optional regionCohorts & ?region= filtering
  const auth = { "x-ftdp-api-key": "region-op-key" };
  const badOffer = await call("POST", "/v1/retargeting/offers", auth, {
    sponsorName: "Bad Geo",
    topic: "clean-energy",
    headline: "Nope",
    bodyText: "Reject ZIPs",
    ctaUrl: "https://badgeo.example/deal",
    regionCohorts: ["90210"],
  });
  assert.equal(badOffer.status, 400);

  const caOfferRes = await call("POST", "/v1/retargeting/offers", auth, {
    sponsorName: "CA Solar",
    topic: "clean-energy",
    headline: "Canada only",
    bodyText: "Solar deal for Canada",
    ctaUrl: "https://casolar.example/deal",
    regionCohorts: ["ca"],
  });
  assert.equal(caOfferRes.status, 201);
  const usOfferRes = await call("POST", "/v1/retargeting/offers", auth, {
    sponsorName: "US Solar",
    topic: "clean-energy",
    headline: "US East Coast solar",
    bodyText: "Solar deal for US-ET",
    ctaUrl: "https://ussolar.example/deal",
    regionCohorts: ["us-et"],
  });
  assert.equal(usOfferRes.status, 201);
  const etOffers = JSON.parse((await call("GET", "/v1/retargeting/offers?region=US-ET")).body).offers;
  assert.deepEqual(etOffers.map((o: { sponsorName: string }) => o.sponsorName), ["US Solar"]);
  assert.deepEqual(etOffers[0].regionCohorts, ["US-ET"]);
  assert.equal((await call("GET", "/v1/retargeting/offers?region=90210")).status, 400);
});
