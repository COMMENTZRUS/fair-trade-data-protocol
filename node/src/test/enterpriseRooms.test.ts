import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { createFtdpServer } from "../server";
import { FtdpStore } from "../store";

function sha256Hex(v: string): string {
  return crypto.createHash("sha256").update(v, "utf8").digest("hex");
}

function makeAuthServer() {
  const store = new FtdpStore();
  const apiKey = "ftdp_op_test_key_enterprise_12345";
  const srv = createFtdpServer({
    store,
    apiKey,
    jwtSecret: "test-jwt-secret-enterprise-rooms",
  });
  return { store, apiKey, fetchImpl: srv.fetchImpl };
}

async function createAgentKey(
  fetchImpl: typeof fetch,
  apiKey: string,
  name: string,
  tenantId: string,
  scopes: string[] = ["read:catalog", "query:union"]
): Promise<string> {
  const res = await fetchImpl("http://ftdp.local/v1/agents/keys", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-api-key": apiKey },
    body: JSON.stringify({ name, tenantId, scopes }),
  });
  assert.equal(res.status, 201);
  const body = (await res.json()) as { key?: string; apiKey?: string };
  const raw = body.key || body.apiKey;
  assert.ok(raw && raw.startsWith("ftdp_agt_"), "Expected ftdp_agt_ key");
  return raw;
}

test("Private Data Unions: invite-only lifecycle, 403 isolation, replay block, FTDP_CONSENT_V1 receipt & pause switch", async () => {
  const { apiKey, fetchImpl } = makeAuthServer();
  const adminKey = await createAgentKey(fetchImpl, apiKey, "Union Admin", "org_alpha");
  const buyerKey = await createAgentKey(fetchImpl, apiKey, "Enterprise Buyer", "org_beta");
  const outsiderKey = await createAgentKey(fetchImpl, apiKey, "Outsider", "org_gamma");

  // Unauthenticated creation fails closed
  const unauthRes = await fetchImpl("http://ftdp.local/v1/private-unions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Should Fail" }),
  });
  assert.equal(unauthRes.status, 401);

  // Admin creates private union
  const createRes = await fetchImpl("http://ftdp.local/v1/private-unions", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": adminKey },
    body: JSON.stringify({
      name: "US Retail Alliance",
      complianceProfile: "US-CCPA",
      settlementRail: "solana-usdc",
      pricePerQueryUsdc: 12.5,
      requireMemberApproval: true,
      requireBuyerApproval: true,
    }),
  });
  assert.equal(createRes.status, 201);
  const created = (await createRes.json()) as { data: { id: string; myRole: string; onChainPlan: { unionIdBytes32: string } } };
  const unionId = created.data.id;
  assert.equal(created.data.myRole, "owner");

  // Outsider cannot read or query private union
  const outList = await fetchImpl("http://ftdp.local/v1/private-unions", {
    headers: { "x-ftdp-agent-key": outsiderKey },
  });
  assert.equal(outList.status, 200);
  const outListBody = (await outList.json()) as { data: unknown[] };
  assert.equal(outListBody.data.length, 0);

  const outQuery = await fetchImpl(`http://ftdp.local/v1/private-unions/${unionId}/query`, {
    method: "POST",
    headers: { "x-ftdp-agent-key": outsiderKey },
  });
  assert.equal(outQuery.status, 403);

  // Admin creates single-use buyer invite
  const invRes = await fetchImpl(`http://ftdp.local/v1/private-unions/${unionId}/invites`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": adminKey },
    body: JSON.stringify({ role: "buyer", expiresInHours: 24 }),
  });
  assert.equal(invRes.status, 201);
  const invBody = (await invRes.json()) as { inviteCode: string };
  assert.ok(invBody.inviteCode.startsWith("ftdp_inv_"));

  // Buyer redeems invite code
  const joinRes = await fetchImpl(`http://ftdp.local/v1/private-unions/${unionId}/join`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": buyerKey },
    body: JSON.stringify({ inviteCode: invBody.inviteCode }),
  });
  assert.equal(joinRes.status, 200);

  // Replay by outsider is rejected with 409
  const replayRes = await fetchImpl(`http://ftdp.local/v1/private-unions/${unionId}/join`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": outsiderKey },
    body: JSON.stringify({ inviteCode: invBody.inviteCode }),
  });
  assert.equal(replayRes.status, 409);

  // Approved buyer queries union and receives signed FTDP_CONSENT_V1 receipt with piiFields: 0
  const okQuery = await fetchImpl(`http://ftdp.local/v1/private-unions/${unionId}/query`, {
    method: "POST",
    headers: { "x-ftdp-agent-key": buyerKey },
  });
  assert.equal(okQuery.status, 200);
  const queryBody = (await okQuery.json()) as {
    data: { piiFields: number; rowsExposed: number; settlement: { publisherShareUsdc: number } };
    receipt: { format: string; piiFields: number; receiptId: string };
  };
  assert.equal(queryBody.data.piiFields, 0);
  assert.equal(queryBody.data.rowsExposed, 0);
  assert.equal(queryBody.receipt.format, "FTDP_CONSENT_V1");
  assert.equal(queryBody.receipt.piiFields, 0);

  // Admin pauses union -> buyer query is blocked immediately
  const pauseRes = await fetchImpl(`http://ftdp.local/v1/private-unions/${unionId}/allowlist`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": adminKey },
    body: JSON.stringify({ paused: true }),
  });
  assert.equal(pauseRes.status, 200);

  const pausedQuery = await fetchImpl(`http://ftdp.local/v1/private-unions/${unionId}/query`, {
    method: "POST",
    headers: { "x-ftdp-agent-key": buyerKey },
  });
  assert.equal(pausedQuery.status, 403);
});

test("Enterprise Data Clean Rooms: raw PII rejected, k-anonymity suppression, DP budget 429, audit log & public simulator", async () => {
  const { apiKey, fetchImpl } = makeAuthServer();
  const brandKey = await createAgentKey(fetchImpl, apiKey, "Brand Partner", "brand_us");
  const pubKey = await createAgentKey(fetchImpl, apiKey, "Publisher Partner", "pub_us");

  // Public blueprints + simulator work without login
  const tplRes = await fetchImpl("http://ftdp.local/v1/clean-rooms/templates");
  assert.equal(tplRes.status, 200);
  const tplBody = (await tplRes.json()) as { data: unknown[] };
  assert.ok(tplBody.data.length >= 4);

  const simRes = await fetchImpl("http://ftdp.local/v1/clean-rooms/simulate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      algorithm: "conversion_attribution",
      minCohortSize: 50,
      differentialPrivacyEnabled: true,
      epsilon: 0.5,
    }),
  });
  assert.equal(simRes.status, 200);
  const simBody = (await simRes.json()) as {
    data: {
      rowsExposed: number;
      piiFields: number;
      summary: { suppressedSegmentsCount: number; matchedOverlap: number };
      segments: Array<{ segment: string; suppressed: boolean; matchedCount: number | null }>;
    };
  };
  assert.equal(simBody.data.rowsExposed, 0);
  assert.equal(simBody.data.piiFields, 0);
  assert.ok(simBody.data.summary.matchedOverlap > 0);
  assert.ok(simBody.data.summary.suppressedSegmentsCount >= 1);
  for (const s of simBody.data.segments) {
    if (s.suppressed) assert.equal(s.matchedCount, null);
  }

  // Create real clean room with k=20 and tight DP budget (1.0 total, 0.5 per query => 2 jobs allowed, 3rd returns 429)
  const createRes = await fetchImpl("http://ftdp.local/v1/clean-rooms", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": brandKey },
    body: JSON.stringify({
      name: "Q4 Retail Media Clean Room",
      template: "retail_media_attribution",
      minCohortSize: 20,
      differentialPrivacyEnabled: true,
      epsilonPerQuery: 0.5,
      maxEpsilonBudget: 1.0,
      approvedAlgorithms: ["audience_overlap", "conversion_attribution"],
    }),
  });
  assert.equal(createRes.status, 201);
  const room = (await createRes.json()) as { data: { id: string } };
  const roomId = room.data.id;

  // Reject raw email PII fail-closed
  const piiRes = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${roomId}/datasets`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": brandKey },
    body: JSON.stringify({
      name: "Bad Upload",
      hashedRows: [{ keyHash: sha256Hex("ok"), email: "raw@example.com", segment: "test", topic: "test" }],
    }),
  });
  assert.equal(piiRes.status, 400);

  // Invite publisher partner as contributor
  const invRes = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${roomId}/invites`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": brandKey },
    body: JSON.stringify({ role: "contributor" }),
  });
  assert.equal(invRes.status, 201);
  const { inviteCode } = (await invRes.json()) as { inviteCode: string };

  const joinRes = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${roomId}/join`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": pubKey },
    body: JSON.stringify({ inviteCode }),
  });
  assert.equal(joinRes.status, 200);

  // Upload Brand hashed cohort (25 runners + 8 niche VIPs)
  const brandRows = [
    ...Array.from({ length: 25 }, (_, i) => ({
      keyHash: sha256Hex(`user-runner-${i}`),
      segment: "runners",
      topic: "running-shoes",
      converted: i % 5 === 0,
      revenueUsdc: 150,
    })),
    ...Array.from({ length: 8 }, (_, i) => ({
      keyHash: sha256Hex(`user-niche-${i}`),
      segment: "niche-vip",
      topic: "luxury",
      converted: true,
      revenueUsdc: 900,
    })),
  ];
  const pubRows = [
    ...Array.from({ length: 25 }, (_, i) => ({
      keyHash: sha256Hex(`user-runner-${i}`),
      segment: "runners",
      topic: "running-shoes",
      dwellSeconds: 70,
      scrollPct: 85,
    })),
    ...Array.from({ length: 8 }, (_, i) => ({
      keyHash: sha256Hex(`user-niche-${i}`),
      segment: "niche-vip",
      topic: "luxury",
      dwellSeconds: 95,
      scrollPct: 90,
    })),
  ];

  const ds1 = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${roomId}/datasets`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": brandKey },
    body: JSON.stringify({ name: "Brand CRM", partnerLabel: "US Brand", hashedRows: brandRows }),
  });
  assert.equal(ds1.status, 201);

  const ds2 = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${roomId}/datasets`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": pubKey },
    body: JSON.stringify({ name: "Publisher Audience", partnerLabel: "News Co", hashedRows: pubRows }),
  });
  assert.equal(ds2.status, 201);

  // Unapproved algorithm rejected with 403
  const badAlgo = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${roomId}/jobs`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": brandKey },
    body: JSON.stringify({ algorithm: "ai_rag_feature_summary" }),
  });
  assert.equal(badAlgo.status, 403);

  // Job 1 succeeds: runners (>=20) visible, niche-vip (8 < 20) suppressed!
  const j1 = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${roomId}/jobs`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": brandKey },
    body: JSON.stringify({ algorithm: "audience_overlap" }),
  });
  assert.equal(j1.status, 200);
  const j1Body = (await j1.json()) as {
    data: { rowsExposed: number; piiFields: number; segments: Array<{ segment: string; suppressed: boolean; matchedCount: number | null }> };
  };
  assert.equal(j1Body.data.rowsExposed, 0);
  assert.equal(j1Body.data.piiFields, 0);
  const niche = j1Body.data.segments.find((s) => s.segment === "niche-vip");
  const runners = j1Body.data.segments.find((s) => s.segment === "runners");
  assert.equal(niche?.suppressed, true);
  assert.equal(niche?.matchedCount, null);
  assert.equal(runners?.suppressed, false);

  // Job 2 consumes remaining ε budget (1.0 / 1.0)
  const j2 = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${roomId}/jobs`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": pubKey },
    body: JSON.stringify({ algorithm: "conversion_attribution" }),
  });
  assert.equal(j2.status, 200);

  // Job 3 exceeds DP budget -> 429 privacy_budget_exhausted
  const j3 = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${roomId}/jobs`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": brandKey },
    body: JSON.stringify({ algorithm: "audience_overlap" }),
  });
  assert.equal(j3.status, 429);

  // Audit log records exactly 2 completed executions
  const auditRes = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${roomId}/audit`, {
    headers: { "x-ftdp-agent-key": pubKey },
  });
  assert.equal(auditRes.status, 200);
  const auditBody = (await auditRes.json()) as { data: unknown[] };
  assert.equal(auditBody.data.length, 2);
});
