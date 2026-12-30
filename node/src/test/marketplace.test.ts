import assert from "node:assert/strict";
import test from "node:test";
import { createFtdpServer } from "../server";
import { FtdpStore } from "../store";
import { signJwt } from "../auth";
import { ensureAgenticState, issueScopedAgentKey } from "../agentic/agenticStore";
import { buildSubscriptionPlansForUnion, ensureDefaultComputeAlgorithms } from "../agentic/marketplace";
import { PiiEnvelopeCrypto } from "../piiCrypto";

function createTestMarketplaceServer() {
  const store = new FtdpStore();
  ensureAgenticState(store);
  const jwtSecret = "marketplace-test-jwt-secret-123456789012345678";
  const apiKey = "marketplace-admin-key";
  const nowSec = 1_765_500_000;
  const piiCrypto = new PiiEnvelopeCrypto("marketplace-master-key-0123456789abcdef");

  const { fetchImpl } = createFtdpServer({
    store,
    apiKey,
    jwtSecret,
    piiCrypto,
    nowSec: () => nowSec,
    antiReconstructionStrict: true,
    x402PaymentVerifier: async ({ challenge, proof }) => {
      if (proof.txSignature.startsWith("valid-sig-")) {
        return { verified: true, payer: "SolanaTestBuyer111111111111111111111111111" };
      }
      return { verified: false, reason: `Rejected test tx for ${challenge.nonce}` };
    },
  });

  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetchImpl(`http://ftdp.local${path}`, {
      method,
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      // SSE or text response
    }
    return { status: res.status, headers: res.headers, text, json: json as Record<string, unknown> };
  };

  const buyerJwt = signJwt(
    {
      sub: "did:privy:buyer_1",
      privyUserId: "did:privy:buyer_1",
      email: "buyer@example.com",
      wallet: "0x1111111111111111111111111111111111111111",
      iat: nowSec,
      exp: nowSec + 3600,
    },
    jwtSecret
  );
  const stewardKey = issueScopedAgentKey(store, {
    name: "steward-test-key",
    scopes: ["read:catalog", "query:union", "write:pricing"],
    tenantId: "tenant_steward",
    ownerAddress: "0x2222222222222222222222222222222222222222",
    nowSec,
  });

  return { store, call, apiKey, buyerJwt, stewardToken: stewardKey.rawKey, nowSec };
}

test("Ocean-Inspired USDC Marketplace: free k>=10 sample, SLA score, 1-click USDC passes, C2D algos, bounties, public goods, EU AI Act lineage & MCP", async () => {
  const { call, apiKey, buyerJwt, stewardToken } = createTestMarketplaceServer();
  const unionId = "du_ai_training_verified";

  // 1. Catalog includes Quality SLA (0-100), sampleUrl & USDC subscription plans (zero utility tokens)
  const catRes = await call("GET", "/v1/x402/unions");
  assert.equal(catRes.status, 200);
  const unions = catRes.json.data as Array<Record<string, unknown>>;
  assert.equal(unions.length, 5);
  const target = unions.find((u) => u.id === unionId)!;
  const sla = target.qualitySla as { score: number; grade: string; breakdown: Record<string, number> };
  assert.ok(sla && sla.score >= 0 && sla.score <= 100);
  assert.equal(sla.breakdown.zeroPiiIntegrity, 25);
  assert.ok(Array.isArray(target.subscriptionPlans) && (target.subscriptionPlans as unknown[]).length === 3);

  // 2. Free k>=20 sample endpoint ($0.00, zero PII, strict anti-reconstruction)
  const sampleRes = await call("GET", `/v1/x402/unions/${unionId}/sample`);
  assert.equal(sampleRes.status, 200);
  assert.equal(sampleRes.json.priceUsdc, 0);
  assert.equal(sampleRes.json.piiFields, 0);
  assert.equal(sampleRes.json.sampleMode, "k_anon_preview");
  assert.equal((sampleRes.json.privacyGuarantees as Record<string, unknown>).kThreshold, 20);

  // 3. 1-Click USDC Subscription Pass lifecycle (402 -> 201 -> query -> SSE feed -> revoke -> 403)
  const plansRes = await call("GET", "/v1/subscriptions/plans");
  assert.equal(plansRes.status, 200);
  assert.equal(plansRes.json.currency, "USDC");
  assert.equal(plansRes.json.zeroTokensRequired, true);

  const challengeRes = await call(
    "POST",
    "/v1/subscriptions/passes",
    { unionId, tier: "24h" },
    { Authorization: `Bearer ${buyerJwt}` }
  );
  assert.equal(challengeRes.status, 402);
  const req = challengeRes.json.paymentRequirements as { nonce: string; memo: string; amountUsdc: number };
  assert.ok(req.memo.startsWith("ftdp:sub:"));

  const mintRes = await call(
    "POST",
    "/v1/subscriptions/passes",
    {
      unionId,
      tier: "24h",
      paymentProof: { nonce: req.nonce, txSignature: "valid-sig-sub-pass-001" },
    },
    { Authorization: `Bearer ${buyerJwt}` }
  );
  assert.equal(mintRes.status, 201);
  const passToken = mintRes.json.passToken as string;
  const pass = mintRes.json.pass as { passId: string; remainingQueries: number; queryQuota: number };
  assert.ok(passToken.startsWith("ftdp_sub_"));

  // Use prepaid pass token directly on x402 query endpoint
  const passQueryRes = await call(
    "GET",
    `/v1/x402/unions/${unionId}/query`,
    undefined,
    { "x-ftdp-subscription-pass": passToken }
  );
  assert.equal(passQueryRes.status, 200);
  assert.equal(passQueryRes.json.protocol, "subscription-pass");

  // Finite SSE snapshot feed
  const sseRes = await call(
    "GET",
    `/v1/subscriptions/passes/${pass.passId}/feed?format=sse`,
    undefined,
    { "x-ftdp-subscription-pass": passToken }
  );
  assert.equal(sseRes.status, 200);
  assert.match(sseRes.headers.get("content-type") || "", /text\/event-stream/);
  assert.match(sseRes.text, /event: cohort_snapshot/);
  assert.match(sseRes.text, /event: complete/);

  // Revoke pass -> reuse blocked
  const revRes = await call("DELETE", `/v1/subscriptions/passes/${pass.passId}`, undefined, {
    Authorization: `Bearer ${buyerJwt}`,
  });
  assert.equal(revRes.status, 200);
  const blockedRes = await call(
    "GET",
    `/v1/x402/unions/${unionId}/query`,
    undefined,
    { "x-ftdp-subscription-pass": passToken }
  );
  assert.equal(blockedRes.status, 403);

  // 4. Compute-to-Data Algorithm Marketplace (reject bad SHA/PII, publish, dry-run, paid 85/11.5/3.5 split)
  const badAlgRes = await call(
    "POST",
    "/v1/compute/algorithms",
    {
      name: "Bad Email Algo",
      description: "leak test@example.com",
      runtime: "wasm",
      artifactUri: "oci://ghcr.io/org/alg:1.0.0",
      artifactSha256: "not-a-hash",
      authorPayoutWallet: "5wHkEuLUCebJJ99fTbCqDJsHd6sY2ydfabcUTSb1y8uK",
    },
    { Authorization: `Bearer ${buyerJwt}` }
  );
  assert.equal(badAlgRes.status, 400);

  const progIdAlgRes = await call(
    "POST",
    "/v1/compute/algorithms",
    {
      name: "Program ID Payout Rejected",
      description: "Program ID must not be allowed as author payout wallet.",
      runtime: "wasm",
      artifactUri: "oci://ghcr.io/acme/retail-lift:1.0.0",
      artifactSha256: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      pricePerRunUsdc: 1.0,
      authorPayoutWallet: "5wHkEuLUCebJJ99fTbCqDJsHd6sY2ydfabcUTSb1y8uK",
    },
    { Authorization: `Bearer ${buyerJwt}` }
  );
  assert.equal(progIdAlgRes.status, 400);

  const pubAlgRes = await call(
    "POST",
    "/v1/compute/algorithms",
    {
      name: "Retail Lift WASM",
      description: "Zero-PII conversion lift scorer compiled to WASM.",
      runtime: "wasm",
      artifactUri: "oci://ghcr.io/acme/retail-lift:1.0.0",
      artifactSha256: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      pricePerRunUsdc: 1.0,
      authorPayoutWallet: "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui",
    },
    { Authorization: `Bearer ${buyerJwt}` }
  );
  assert.equal(pubAlgRes.status, 201);
  const algId = (pubAlgRes.json.data as { id: string }).id;

  const dryRunRes = await call("POST", `/v1/compute/algorithms/${algId}/run`, {
    unionId,
    dryRun: true,
  });
  assert.equal(dryRunRes.status, 200);
  assert.equal(dryRunRes.json.dryRun, true);
  assert.equal(dryRunRes.json.piiFields, 0);

  const alg402 = await call("POST", `/v1/compute/algorithms/${algId}/run`, { unionId }, {
    Authorization: `Bearer ${buyerJwt}`,
  });
  assert.equal(alg402.status, 402);
  const algReq = alg402.json.paymentRequirements as { nonce: string };

  const algPaid = await call(
    "POST",
    `/v1/compute/algorithms/${algId}/run`,
    { unionId, paymentProof: { nonce: algReq.nonce, txSignature: "valid-sig-alg-001" } },
    { Authorization: `Bearer ${buyerJwt}` }
  );
  assert.equal(algPaid.status, 200);
  const split = algPaid.json.revenueSplitUsdc as { dataOwnersUsdc: number; algorithmAuthorUsdc: number; protocolFeeUsdc: number };
  assert.equal(split.dataOwnersUsdc, 0.85);
  assert.equal(split.algorithmAuthorUsdc, 0.115);
  assert.equal(split.protocolFeeUsdc, 0.035);

  // 5. Public Escrowed Data Bounties Board (unfunded award rejected C6 -> escrow -> claim -> award)
  // Stay within the default $50/day tenant ceiling ($40 pass + $1 C2D algo + $5 bounty = $46)
  const postBounty = await call(
    "POST",
    "/v1/bounties",
    {
      title: "Q1 Independent Climate Readers",
      topic: "clean-energy",
      description: "Looking for consented editorial topic intent cohorts.",
      budgetUsdc: 8,
      minContributorSites: 1,
    },
    { Authorization: `Bearer ${buyerJwt}` }
  );
  assert.equal(postBounty.status, 201);
  const bountyId = (postBounty.json.data as { id: string }).id;
  const escrowReq = postBounty.json.escrowChallenge as { nonce: string };
  assert.ok(escrowReq);

  // Claiming before any live contributor site exists MUST fail closed (server-side contributorCount)
  const claimNoContrib = await call(
    "POST",
    `/v1/bounties/${bountyId}/claim`,
    { unionId, priceUsdc: 5, notes: "Should fail with 0 contributors." },
    { "x-ftdp-agent-key": stewardToken }
  );
  assert.equal(claimNoContrib.status, 400);

  // Seed one verified publisher signal so union meets minContributorSites = 1
  const seedSig = await call(
    "POST",
    `/v1/unions/${unionId}/signals`,
    {
      unionId,
      publisherId: "climate-news.example",
      category: "clean-energy",
      engagementBucket: "read_deep",
      consentGranted: true,
      piiFields: 0,
    },
    { "x-ftdp-api-key": apiKey }
  );
  assert.equal(seedSig.status, 201);

  const claimRes = await call(
    "POST",
    `/v1/bounties/${bountyId}/claim`,
    { unionId, priceUsdc: 5, notes: "Ready with verified zero-PII cohorts." },
    { "x-ftdp-agent-key": stewardToken }
  );
  assert.equal(claimRes.status, 201);
  const quoteId = (claimRes.json.data as { quoteId: string }).quoteId;

  // Awarding an unfunded bounty MUST fail closed (C6)
  const unfundedAward = await call(
    "POST",
    `/v1/bounties/${bountyId}/award`,
    { quoteId },
    { Authorization: `Bearer ${buyerJwt}` }
  );
  assert.equal(unfundedAward.status >= 400, true);

  // Create & fund an escrowed bounty with verified x402 payment proof
  const fundedBounty = await call(
    "POST",
    "/v1/bounties",
    {
      title: "Q1 Verified Climate Readers",
      topic: "clean-energy",
      description: "Escrowed USDC bounty for consented editorial cohorts.",
      budgetUsdc: 8,
      minContributorSites: 1,
      paymentProof: { nonce: escrowReq.nonce, txSignature: "valid-sig-bounty-001" },
    },
    { Authorization: `Bearer ${buyerJwt}` }
  );
  assert.equal(fundedBounty.status, 201);
  const fundedBountyId = (fundedBounty.json.data as { id: string }).id;
  assert.equal((fundedBounty.json.data as { escrowStatus: string }).escrowStatus, "escrowed_usdc");

  const fundedClaim = await call(
    "POST",
    `/v1/bounties/${fundedBountyId}/claim`,
    { unionId, priceUsdc: 5, notes: "Verified cohort quote." },
    { "x-ftdp-agent-key": stewardToken }
  );
  assert.equal(fundedClaim.status, 201);
  const fundedQuoteId = (fundedClaim.json.data as { quoteId: string }).quoteId;

  const awardRes = await call(
    "POST",
    `/v1/bounties/${fundedBountyId}/award`,
    { quoteId: fundedQuoteId },
    { Authorization: `Bearer ${buyerJwt}` }
  );
  assert.equal(awardRes.status, 200);
  assert.equal(awardRes.json.awarded, true);
  assert.equal((awardRes.json.data as { escrowStatus: string }).escrowStatus, "released");

  // 6. Free Public-Goods Tier ($0.00) + EU AI Act Art. 53 Model Training Lineage Manifest
  const pgList = await call("GET", "/v1/public-goods/datasets");
  assert.equal(pgList.status, 200);
  const firstPg = (pgList.json.data as Array<{ id: string }>)[0];
  const pgQuery = await call("GET", `/v1/public-goods/datasets/${firstPg.id}/query`);
  assert.equal(pgQuery.status, 200);
  assert.equal(pgQuery.json.priceUsdc, 0);
  assert.equal(pgQuery.json.piiFields, 0);
  // Lineage manifest uses a settled, owned FTDP_CONSENT_V1 receipt (from the paid C2D run above)
  const settledReceiptId = (algPaid.json.receipt as { receiptId: string }).receiptId;

  const linCreate = await call(
    "POST",
    "/v1/lineage/manifests",
    {
      modelName: "FairLLM-Eval-7B",
      modelVersion: "1.2.0",
      organizationName: "Open Research Lab",
      modelArtifactSha256: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      trainingPurpose: "rag_grounding",
      unionIds: [unionId],
      publicGoodIds: [firstPg.id],
      receiptIds: [settledReceiptId],
    },
    { Authorization: `Bearer ${buyerJwt}` }
  );
  assert.equal(linCreate.status, 201);
  const manifestId = (linCreate.json.data as { manifestId: string }).manifestId;

  const linVerify = await call("GET", `/v1/lineage/manifests/${manifestId}/verify`);
  assert.equal(linVerify.status, 200);
  assert.equal(linVerify.json.valid, true);
  assert.equal(linVerify.json.groth16Verified, true);
  assert.equal(linVerify.json.euAiActArticle53Ready, true);
  assert.equal(linVerify.json.piiFields, 0);
  assert.equal(linVerify.json.verifiedReceiptsCount, 1);

  // 7. MCP Tools: ftdp_get_union_sample & ftdp_verify_model_lineage (12 total tools)
  const mcpSample = await call(
    "POST",
    "/mcp",
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "ftdp_get_union_sample", arguments: { unionId } },
    },
    { "x-ftdp-agent-key": stewardToken }
  );
  assert.equal(mcpSample.status, 200);
  const parsedSample = JSON.parse(
    ((mcpSample.json.result as { content: Array<{ text: string }> }).content[0]).text
  ) as { priceUsdc: number; piiFields: number };
  assert.equal(parsedSample.priceUsdc, 0);
  assert.equal(parsedSample.piiFields, 0);

  const mcpLineage = await call(
    "POST",
    "/mcp",
    {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "ftdp_verify_model_lineage", arguments: { manifestId } },
    },
    { "x-ftdp-agent-key": stewardToken }
  );
  assert.equal(mcpLineage.status, 200);
  const parsedLin = JSON.parse(
    ((mcpLineage.json.result as { content: Array<{ text: string }> }).content[0]).text
  ) as { valid: boolean; groth16Verified: boolean; piiFields: number };
  assert.equal(parsedLin.valid, true);
  assert.equal(parsedLin.groth16Verified, true);
  assert.equal(parsedLin.piiFields, 0);
});

test("Pricing ladder & idempotent legacy default price migration preserve custom overrides", async () => {
  const store = new FtdpStore();
  // Seed legacy default prices on 3 unions + custom override on 1 union
  const agInit = ensureAgenticState(store);
  agInit.unionCatalog["ftdp-panorama-behavioral-ad-union"].pricePerQueryUsdc = 0.02;
  agInit.unionCatalog.du_ai_training_verified.pricePerQueryUsdc = 0.05;
  agInit.unionCatalog.du_topnews_crypto_pulse.pricePerQueryUsdc = 0.01;
  agInit.unionCatalog.du_ugc_creator_trends.pricePerQueryUsdc = 0.77; // custom override must stay untouched

  // Seed legacy curated algorithm prices
  const algsInit = ensureDefaultComputeAlgorithms(store);
  algsInit.alg_ftdp_roas_lift_v1.pricePerRunUsdc = 0.05;
  algsInit.alg_ftdp_rag_quality_v1.pricePerRunUsdc = 0.03;

  // Re-run idempotent migrations
  const ag = ensureAgenticState(store);
  assert.equal(ag.unionCatalog["ftdp-panorama-behavioral-ad-union"].pricePerQueryUsdc, 0.25);
  assert.equal(ag.unionCatalog.du_ai_training_verified.pricePerQueryUsdc, 0.5);
  assert.equal(ag.unionCatalog.du_topnews_crypto_pulse.pricePerQueryUsdc, 0.15);
  assert.equal(ag.unionCatalog.du_ugc_creator_trends.pricePerQueryUsdc, 0.77);

  // Verify fresh store matches complete coherent schedule
  const freshStore = new FtdpStore();
  const freshAg = ensureAgenticState(freshStore);
  const expected: Array<[string, number, [number, number, number]]> = [
    ["du_topnews_crypto_pulse", 0.15, [12, 135, 1350]],
    ["du_ugc_creator_trends", 0.2, [16, 180, 1800]],
    ["ftdp-panorama-behavioral-ad-union", 0.25, [20, 225, 2250]],
    ["du_ecommerce_shopping_intent", 0.35, [28, 315, 3150]],
    ["du_ai_training_verified", 0.5, [40, 450, 4500]],
  ];
  for (const [id, perQuery, [p24h, p30d, pAnnual]] of expected) {
    const u = freshAg.unionCatalog[id];
    assert.equal(u.pricePerQueryUsdc, perQuery);
    const plans = buildSubscriptionPlansForUnion(u);
    assert.deepEqual(
      plans.map((p) => p.priceUsdc),
      [p24h, p30d, pAnnual]
    );
    assert.equal(pAnnual, p30d * 10);
  }

  const migratedAlgs = ensureDefaultComputeAlgorithms(store);
  assert.equal(migratedAlgs.alg_ftdp_roas_lift_v1.pricePerRunUsdc, 5.0);
  assert.equal(migratedAlgs.alg_ftdp_rag_quality_v1.pricePerRunUsdc, 2.5);
  assert.equal(migratedAlgs.alg_ftdp_cohort_scorer_v1.pricePerRunUsdc, 0);
  assert.equal(migratedAlgs.alg_ftdp_roas_lift_v1.artifactVerified, true);
  assert.ok(Object.keys(migratedAlgs).length >= 8);
});
