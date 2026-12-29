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
  assert.equal(poolsJson.pools[0].merchantCount, 20);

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
  // Under strict Discrete Gaussian zCDP (sigma ~ 64.2 over 48 counts), noisy <= 0 omits the bucket (~23% probability).
  // Assert the non-negative DP contract without flaking while verifying subregions are never leaked.
  if (sample.preview.regionCohorts.US !== undefined) {
    assert.equal(typeof sample.preview.regionCohorts.US, "number");
    assert.ok(sample.preview.regionCohorts.US >= 0, `Expected non-negative DP-noised US bucket, got ${sample.preview.regionCohorts.US}`);
  }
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

test("Security regressions: nullifier ownership/grants, residual-k x402 rollup, lookalike validation, suppression caps & piiGuard", async () => {
  const { signJwt } = await import("../auth");
  const { scanForRawPii } = await import("../agentic/piiGuard");
  const { submitVerifiedRisc0Receipt } = await import("../agentic/passport");
  const { getConsentRevocationSummary } = await import("../agentic/forceRevoke");
  const { resolvePinnedImageId } = await import("../agentic/risc0Verifier");
  const { ensureDefaultComputeAlgorithms } = await import("../agentic/marketplace");
  const { encodeBase58 } = await import("@ftdp/sdk");

  const store = new FtdpStore();
  const jwtSecret = "sec-reg-jwt-secret";
  const srv = createFtdpServer({
    store,
    apiKey: "sec-reg-op-key",
    jwtSecret,
    antiReconstructionStrict: true,
  });
  const nowSec = Math.floor(Date.now() / 1000);
  const ownerWallet = encodeBase58(Buffer.alloc(32, 0x11));
  const pubWallet = encodeBase58(Buffer.alloc(32, 0x22));
  const attackerWallet = encodeBase58(Buffer.alloc(32, 0x33));
  const ownerJwt = signJwt({ chain: "solana", publicKey: ownerWallet, exp: nowSec + 3600 }, jwtSecret);
  const grantedJwt = signJwt({ chain: "solana", publicKey: pubWallet, exp: nowSec + 3600 }, jwtSecret);
  const attackerJwt = signJwt({ chain: "solana", publicKey: attackerWallet, exp: nowSec + 3600 }, jwtSecret);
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

  // 1. Default curated compute algorithms never hold executable admin-union program ID
  const algs = ensureDefaultComputeAlgorithms(store);
  for (const id of ["alg_ftdp_roas_lift_v1", "alg_ftdp_rag_quality_v1", "alg_ftdp_cohort_scorer_v1"]) {
    assert.notEqual(algs[id].authorPayoutWallet, "5wHkEuLUCebJJ99fTbCqDJsHd6sY2ydfabcUTSb1y8uK");
  }

  // 2. Nullifier cross-tenant poisoning blocked (403); owner & publisherGrants allowed (200)
  const offerRes = await call(
    "POST",
    "/v1/retargeting/offers",
    { authorization: `Bearer ${ownerJwt}` },
    {
      sponsorName: "Owner Brand",
      topic: "running",
      headline: "Owner deal",
      bodyText: "Zero pixel retargeting offer",
      ctaUrl: "https://ownerbrand.example/offer",
      publisherGrants: [pubWallet.toLowerCase()],
    }
  );
  assert.equal(offerRes.status, 201);
  const offerId = JSON.parse(offerRes.body).offer.offerId as string;
  const pubCatalog = JSON.parse((await call("GET", "/v1/retargeting/offers?topic=running")).body);
  assert.equal(pubCatalog.offers[0].publisherGrants, undefined);

  const week = currentIsoWeekBucket(nowSec);
  const nullifierPayload = {
    offerId,
    epochWeek: week,
    nullifierHash: "0x" + "aa".repeat(32),
    eventType: "impression",
  };
  const attackNullifier = await call(
    "POST",
    "/v1/retargeting/nullifiers",
    { authorization: `Bearer ${attackerJwt}` },
    nullifierPayload
  );
  assert.equal(attackNullifier.status, 403);
  const grantedNullifier = await call(
    "POST",
    "/v1/retargeting/nullifiers",
    { authorization: `Bearer ${grantedJwt}` },
    nullifierPayload
  );
  assert.equal(grantedNullifier.status, 200);
  const ownerNullifier = await call(
    "POST",
    "/v1/retargeting/nullifiers",
    { authorization: `Bearer ${ownerJwt}` },
    { ...nullifierPayload, nullifierHash: "0x" + "bb".repeat(32) }
  );
  assert.equal(ownerNullifier.status, 200);

  // 3. Lookalike rejects empty seeds with 400 BEFORE burning daily budget
  for (let i = 0; i < 8; i++) {
    const emptyLk = await call(
      "POST",
      "/v1/retargeting/lookalikes",
      { authorization: `Bearer ${ownerJwt}` },
      { unionId: "ftdp-panorama-behavioral-ad-union", seedCohorts: [], seedKeyHashes: [] }
    );
    assert.equal(emptyLk.status, 400);
  }
  const validLk = await call(
    "POST",
    "/v1/retargeting/lookalikes",
    { authorization: `Bearer ${ownerJwt}` },
    { unionId: "ftdp-panorama-behavioral-ad-union", seedCohorts: [{ topic: "running", intentStage: "cart" }] }
  );
  assert.equal(validLk.status, 200);

  // 4. Suppression per-owner active cap returns 429 instead of evicting other merchants
  for (let i = 0; i < 25; i++) {
    const sr = await call(
      "POST",
      "/v1/retargeting/suppressions",
      { authorization: `Bearer ${ownerJwt}` },
      { offerId, suppressedHashes: ["0x" + (i + 1).toString(16).padStart(64, "0")] }
    );
    assert.equal(sr.status, 201, `Suppression ${i} failed: ${sr.body}`);
  }
  const capSup = await call(
    "POST",
    "/v1/retargeting/suppressions",
    { authorization: `Bearer ${ownerJwt}` },
    { offerId, suppressedHashes: ["0x" + "ff".repeat(32)] }
  );
  assert.equal(capSup.status, 429);

  // 5. Residual-k rollup in x402 sample: 20 US-ET + 3 US-PT -> US-ET must roll up to US so residual 3 isn't leaked
  const seedNode = async (suffix: string, region: string, ip: string) => {
    const nodeId = `node_${suffix.padStart(16, "0")}`;
    const unionIds = ["ftdp-panorama-behavioral-ad-union"];
    const items = [{ topic: "solar", count: 1, intentChannel: "shopping", intentStage: "research" }];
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
      extensionVersion: "3.11.0",
      privacyMode: "standard",
      items,
    }, ip);
  };
  for (let i = 1; i <= 20; i++) {
    assert.equal((await seedNode(`da${i.toString(16)}`, "US-ET", `198.51.100.${i}`)).status, 201);
  }
  for (let i = 1; i <= 3; i++) {
    assert.equal((await seedNode(`db${i.toString(16)}`, "US-PT", `203.0.113.${i}`)).status, 201);
  }
  const resSample = JSON.parse(
    (await call("GET", "/v1/x402/unions/ftdp-panorama-behavioral-ad-union/sample?region=US-ET")).body
  );
  assert.equal(resSample.preview.regionFilter.resolvedRegion, "US");
  assert.equal(resSample.preview.regionFilter.regionRolledUp, true);

  // 6. piiGuard catches stray '%' bypass, rk_live_ secret, and user_email query param
  assert.ok(
    scanForRawPii({ cta: "/offer?discount=50%&e=alice%40example.com" }, "ctaUrl", 0, new Set(["cta"]), {
      allowPlainUrls: true,
    })
  );
  assert.ok(
    scanForRawPii({ cta: "/offer?code=rk_live_1234567890abcdef1234" }, "ctaUrl", 0, new Set(["cta"]), {
      allowPlainUrls: true,
    })
  );
  assert.ok(
    scanForRawPii({ cta: "/offer?user_email=bob" }, "ctaUrl", 0, new Set(["cta"]), {
      allowPlainUrls: true,
    })
  );

  // 7. passport.ts rejects omitted imageId and mismatched revocationRoot
  const baseJournal = {
    version: "FTDP_RISC0_V1" as const,
    unionId: "du_ai_training_verified",
    epochId: 1,
    consentRoot: "0x" + "11".repeat(32),
    schemaHash: "0x" + "22".repeat(32),
    shareWeightsRoot: "0x" + "33".repeat(32),
    totalRecords: 10,
    contributorCount: 5,
    piiFields: 0 as const,
  };
  const missingImg = submitVerifiedRisc0Receipt({
    store,
    rawBody: { unionId: "du_ai_training_verified", journal: baseJournal },
    nowSec,
  });
  assert.equal(missingImg.ok, false);
  if (!missingImg.ok) assert.equal(missingImg.code, "image_id_required");

  const badRev = submitVerifiedRisc0Receipt({
    store,
    rawBody: {
      unionId: "du_ai_training_verified",
      imageId: resolvePinnedImageId(),
      journal: { ...baseJournal, revocationRoot: "0x" + "99".repeat(32) },
    },
    nowSec,
  });
  assert.equal(badRev.ok, false);
  if (!badRev.ok) assert.equal(badRev.code, "revocation_root_mismatch");

  const liveRev = getConsentRevocationSummary(store).consentRevocationRoot;
  assert.match(liveRev, /^0x[0-9a-f]{64}$/);
});

test("Abandonments ?unionId= filter & live Paillier PHE encrypted auction matching (POST /v1/retargeting/he-match)", async () => {
  const { generateRandomKeys } = await import("paillier-bigint");
  const store = new FtdpStore();
  const srv = createFtdpServer({
    store,
    apiKey: "he-op-key",
    jwtSecret: "he-jwt-secret",
  });
  const call = (method: string, path: string, headers: Record<string, string> = {}, body?: unknown) =>
    srv.handleRequest(
      method,
      path,
      { host: "api.fairtradedata.org", ...(body ? { "content-type": "application/json" } : {}), ...headers },
      body ? JSON.stringify(body) : "",
      "198.51.100.77"
    );
  const opAuth = { "x-ftdp-api-key": "he-op-key" };

  // 1. Seed k >= 20 abandonment pools in TWO distinct unions
  for (let i = 0; i < 21; i++) {
    assert.equal(
      (await call("POST", "/v1/retargeting/abandonments", opAuth, {
        unionId: "ftdp-panorama-behavioral-ad-union",
        merchantId: `pan-m-${i}.example`,
        category: "trail-running",
        stage: "cart",
        count: 1,
      })).status,
      201
    );
    assert.equal(
      (await call("POST", "/v1/retargeting/abandonments", opAuth, {
        unionId: "du_ecommerce_shopping_intent",
        merchantId: `eco-m-${i}.example`,
        category: "trail-running",
        stage: "cart",
        count: 1,
      })).status,
      201
    );
  }
  const ecoOnly = JSON.parse((await call("GET", "/v1/retargeting/abandonments?category=trail-running&unionId=du_ecommerce_shopping_intent")).body);
  assert.equal(ecoOnly.pools.length, 1);
  assert.equal(ecoOnly.pools[0].unionId, "du_ecommerce_shopping_intent");
  const allPools = JSON.parse((await call("GET", "/v1/retargeting/abandonments?category=trail-running")).body);
  assert.equal(allPools.pools.length, 2);

  // 2. Seed two active signed offers (one matching, one non-matching)
  const offer1 = await call("POST", "/v1/retargeting/offers", opAuth, {
    sponsorName: "TrailGear",
    unionId: "du_ecommerce_shopping_intent",
    topic: "running-shoes",
    intentStages: ["comparison", "cart"],
    regionCohorts: ["US-TX"],
    headline: "Carbon Trail Shoe Drop",
    bodyText: "Compare marathon fits.",
    offerUsdc: 1.25,
    ctaUrl: "https://trailgear.example/drop",
  });
  assert.equal(offer1.status, 201);
  const offer2 = await call("POST", "/v1/retargeting/offers", opAuth, {
    sponsorName: "ChefCo",
    unionId: "du_ecommerce_shopping_intent",
    topic: "food-cooking",
    intentStages: ["video"],
    headline: "Knife Set Sale",
    bodyText: "Pro kitchenware.",
    offerUsdc: 0.75,
    ctaUrl: "https://chefco.example/knives",
  });
  assert.equal(offer2.status, 201);

  // 3. Reject tiny modulus (< 1024 bits) and invalid slot keys
  const badKey = await call("POST", "/v1/retargeting/he-match", {}, {
    publicKey: { nHex: "abcd", gHex: "abce" },
    ciphertexts: { "running-shoes": "02" },
  });
  assert.equal(badKey.status, 400);

  // 4. Generate 1024-bit Paillier keypair (fast unit test), encrypt padded slots, call /he-match twice
  const keys = await generateRandomKeys(1024, true);
  const pubHex = {
    nHex: keys.publicKey.n.toString(16),
    gHex: keys.publicKey.g.toString(16),
  };
  const ctPayload = {
    publicKey: pubHex,
    ciphertexts: {
      "running-shoes": keys.publicKey.encrypt(2n).toString(16),
      "food-cooking": keys.publicKey.encrypt(0n).toString(16),
      "stage:comparison": keys.publicKey.encrypt(1n).toString(16),
      "stage:cart": keys.publicKey.encrypt(1n).toString(16),
      "stage:video": keys.publicKey.encrypt(0n).toString(16),
      "region:US": keys.publicKey.encrypt(1n).toString(16),
    },
  };
  const heRes1 = await call("POST", "/v1/retargeting/he-match?unionId=du_ecommerce_shopping_intent", {}, ctPayload);
  assert.equal(heRes1.status, 200, heRes1.body);
  const heJson1 = JSON.parse(heRes1.body);
  // Sparse 6-slot dict discloses active slot keys, so zeroPlaintextInterestsSeen must be false
  assert.equal(heJson1.zeroPlaintextInterestsSeen, false);
  assert.match(heJson1.slotVocabPrivacyNote, /padded vocabulary/i);
  assert.equal(heJson1.evaluatedCount, 2);
  assert.match(heJson1.fheRoadmapNote, /TFHE/i);

  // Even modulus, small-prime-factor modulus, and non-coprime g must be rejected (400)
  const evenN = (keys.publicKey.n & ~1n).toString(16);
  const badEvenRes = await call("POST", "/v1/retargeting/he-match", {}, { ...ctPayload, publicKey: { nHex: evenN, gHex: pubHex.gHex } });
  assert.equal(badEvenRes.status, 400);
  const smoothN = (keys.publicKey.n * 3n).toString(16);
  const badSmoothRes = await call("POST", "/v1/retargeting/he-match", {}, { ...ctPayload, publicKey: { nHex: smoothN, gHex: pubHex.gHex } });
  assert.equal(badSmoothRes.status, 400);
  const badGRes = await call("POST", "/v1/retargeting/he-match", {}, { ...ctPayload, publicKey: { nHex: pubHex.nHex, gHex: keys.publicKey.n.toString(16) } });
  assert.equal(badGRes.status, 400);

  // Padded >=20 slot dictionary sets zeroPlaintextInterestsSeen: true
  const paddedCt: Record<string, string> = { ...ctPayload.ciphertexts };
  for (let i = 0; i < 16; i++) paddedCt[`pad-topic-${i}`] = keys.publicKey.encrypt(0n).toString(16);
  const paddedRes = await call("POST", "/v1/retargeting/he-match?unionId=du_ecommerce_shopping_intent", {}, { publicKey: pubHex, ciphertexts: paddedCt });
  assert.equal(paddedRes.status, 200);
  assert.equal(JSON.parse(paddedRes.body).zeroPlaintextInterestsSeen, true);

  const heRes2 = await call("POST", "/v1/retargeting/he-match?unionId=du_ecommerce_shopping_intent", {}, ctPayload);
  const heJson2 = JSON.parse(heRes2.body);
  const trail1 = heJson1.evaluatedOffers.find((o: { topic: string }) => o.topic === "running-shoes");
  const trail2 = heJson2.evaluatedOffers.find((o: { topic: string }) => o.topic === "running-shoes");
  const chef1 = heJson1.evaluatedOffers.find((o: { topic: string }) => o.topic === "food-cooking");
  assert.notEqual(trail1.encryptedScoreHex, trail2.encryptedScoreHex, "Server must re-randomize output ciphertexts");

  // Expected dot-product: running-shoes(2*3=6) + comparison(1*2=2) + cart(1*2=2) + region:US(1*2=2) = 12
  assert.equal(keys.privateKey.decrypt(BigInt("0x" + trail1.encryptedScoreHex)), 12n);
  // Chef offer: food-cooking(0*3) + video(0*2) = 0
  assert.equal(keys.privateKey.decrypt(BigInt("0x" + chef1.encryptedScoreHex)), 0n);
});
