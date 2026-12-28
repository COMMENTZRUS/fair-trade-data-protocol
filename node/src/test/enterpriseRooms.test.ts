import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { ethers } from "ethers";
import { createFtdpServer } from "../server";
import { FtdpStore } from "../store";
import { signJwt } from "../auth";
import { ensureAgenticState } from "../agentic/agenticStore";
import { executeCleanRoomAlgorithm } from "../agentic/enterpriseRooms";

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
  scopes: string[] = ["read:catalog", "query:union", "write:signals", "manage:union"]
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

test("Private Data Unions: scope enforcement, invite-only lifecycle, replay block, unbilled receipt & pause switch", async () => {
  const { apiKey, fetchImpl } = makeAuthServer();
  const adminKey = await createAgentKey(fetchImpl, apiKey, "Union Admin", "org_alpha", [
    "read:catalog",
    "query:union",
    "write:signals",
    "manage:union",
  ]);
  const readOnlyKey = await createAgentKey(fetchImpl, apiKey, "Catalog Bot", "org_alpha", ["read:catalog"]);
  const buyerKey = await createAgentKey(fetchImpl, apiKey, "Enterprise Buyer", "org_beta", [
    "read:catalog",
    "query:union",
  ]);
  const outsiderKey = await createAgentKey(fetchImpl, apiKey, "Outsider", "org_gamma", [
    "read:catalog",
    "query:union",
  ]);

  // C-2: Low-privilege read:catalog key sharing tenantId MUST be blocked from mutations
  const roCreate = await fetchImpl("http://ftdp.local/v1/private-unions", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": readOnlyKey },
    body: JSON.stringify({ name: "Should Be Forbidden" }),
  });
  assert.equal(roCreate.status, 403);

  // Unauthenticated creation fails closed
  const unauthRes = await fetchImpl("http://ftdp.local/v1/private-unions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Should Fail" }),
  });
  assert.equal(unauthRes.status, 401);

  // M-18: Prototype-key lookup must return 404 (never 500)
  for (const protoId of ["constructor", "__proto__", "toString"]) {
    const protoRes = await fetchImpl(`http://ftdp.local/v1/private-unions/${encodeURIComponent(protoId)}`, {
      headers: { "x-ftdp-agent-key": adminKey },
    });
    assert.equal(protoRes.status, 404);
  }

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
  const created = (await createRes.json()) as {
    data: { id: string; myRole: string; stats: { totalUsdc: number }; onChainPlan: { evmFactoryCall: string } };
  };
  const unionId = created.data.id;
  assert.equal(created.data.myRole, "owner");
  assert.ok(created.data.onChainPlan.evmFactoryCall.includes("address(0)"));

  // C-2: read:catalog key cannot mint invites even inside same org
  const roInvite = await fetchImpl(`http://ftdp.local/v1/private-unions/${unionId}/invites`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": readOnlyKey },
    body: JSON.stringify({ role: "buyer", expiresInHours: 24 }),
  });
  assert.equal(roInvite.status, 403);

  // H-14: Invalid invite role rejected with 400 (no silent escalation to "both")
  const badRoleRes = await fetchImpl(`http://ftdp.local/v1/private-unions/${unionId}/invites`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": adminKey },
    body: JSON.stringify({ role: "superadmin", expiresInHours: 24 }),
  });
  assert.equal(badRoleRes.status, 400);

  // M-20: Non-positive TTL rejected with 400
  const badTtlRes = await fetchImpl(`http://ftdp.local/v1/private-unions/${unionId}/invites`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": adminKey },
    body: JSON.stringify({ role: "buyer", expiresInHours: -5 }),
  });
  assert.equal(badTtlRes.status, 400);

  // Outsider cannot read or query private union
  const outList = await fetchImpl("http://ftdp.local/v1/private-unions", {
    headers: { "x-ftdp-agent-key": outsiderKey },
  });
  assert.equal(outList.status, 200);
  assert.equal(((await outList.json()) as { data: unknown[] }).data.length, 0);

  const outQuery = await fetchImpl(`http://ftdp.local/v1/private-unions/${unionId}/query`, {
    method: "POST",
    headers: { "x-ftdp-agent-key": outsiderKey },
  });
  assert.equal(outQuery.status, 403);

  // Admin creates single-use buyer invite (secret entropy not leaked in codePrefix)
  const invRes = await fetchImpl(`http://ftdp.local/v1/private-unions/${unionId}/invites`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": adminKey },
    body: JSON.stringify({ role: "buyer", expiresInHours: 24 }),
  });
  assert.equal(invRes.status, 201);
  const invBody = (await invRes.json()) as { inviteCode: string; invite: { codePrefix: string } };
  assert.ok(invBody.inviteCode.startsWith("ftdp_inv_"));
  assert.ok(invBody.invite.codePrefix.includes("••••"));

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

  // C-4: Approved buyer receives unbilled private_union_query receipt (amountUsdc === 0, totalUsdc unchanged)
  const okQuery = await fetchImpl(`http://ftdp.local/v1/private-unions/${unionId}/query`, {
    method: "POST",
    headers: { "x-ftdp-agent-key": buyerKey },
  });
  assert.equal(okQuery.status, 200);
  const queryBody = (await okQuery.json()) as {
    data: { piiFields: number; rowsExposed: number; billed: boolean };
    receipt: { format: string; piiFields: number; licenseType: string; amountUsdc: number; receiptId: string };
  };
  assert.equal(queryBody.data.piiFields, 0);
  assert.equal(queryBody.data.rowsExposed, 0);
  assert.equal(queryBody.data.billed, false);
  assert.equal(queryBody.receipt.format, "FTDP_CONSENT_V1");
  assert.equal(queryBody.receipt.licenseType, "private_union_query");
  assert.equal(queryBody.receipt.amountUsdc, 0);

  // M-22: Unauthenticated GET /v1/receipts/:id redacts buyerActorId & amountUsdc for private_union_query
  const publicRcpt = await fetchImpl(`http://ftdp.local/v1/receipts/${queryBody.receipt.receiptId}`);
  assert.equal(publicRcpt.status, 200);
  const publicRcptBody = (await publicRcpt.json()) as {
    redacted?: boolean;
    receipt: { buyerActorId?: string; amountUsdc?: number };
  };
  assert.equal(publicRcptBody.redacted, true);
  assert.equal(publicRcptBody.receipt.buyerActorId, undefined);
  assert.equal(publicRcptBody.receipt.amountUsdc, undefined);

  // totalUsdc remains 0 (no forged revenue)
  const detailAfter = await fetchImpl(`http://ftdp.local/v1/private-unions/${unionId}`, {
    headers: { "x-ftdp-agent-key": adminKey },
  });
  const detailBody = (await detailAfter.json()) as { data: { stats: { queriesCount: number; totalUsdc: number } } };
  assert.equal(detailBody.data.stats.queriesCount, 1);
  assert.equal(detailBody.data.stats.totalUsdc, 0);

  // Owner cannot be removed from allowlist
  const rmOwner = await fetchImpl(`http://ftdp.local/v1/private-unions/${unionId}/allowlist`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": adminKey },
    body: JSON.stringify({ removeMember: "org_alpha" }),
  });
  assert.equal(rmOwner.status, 400);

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

test("Enterprise Data Clean Rooms: compliance floors, PII guard, complementary suppression, DP budget & lifecycle", async () => {
  const { apiKey, fetchImpl } = makeAuthServer();
  const brandKey = await createAgentKey(fetchImpl, apiKey, "Brand Partner", "brand_us", [
    "read:catalog",
    "query:union",
    "write:signals",
    "manage:union",
  ]);
  const pubKey = await createAgentKey(fetchImpl, apiKey, "Publisher Partner", "pub_us", [
    "read:catalog",
    "query:union",
    "write:signals",
  ]);
  const analystKey = await createAgentKey(fetchImpl, apiKey, "External Analyst", "analyst_us", [
    "read:catalog",
    "query:union",
  ]);

  // Public blueprints + simulator work without login
  const tplRes = await fetchImpl("http://ftdp.local/v1/clean-rooms/templates");
  assert.equal(tplRes.status, 200);
  assert.ok(((await tplRes.json()) as { data: unknown[] }).data.length >= 4);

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
      segments: Array<{ segment: string; topic: string; suppressed: boolean; matchedCount: number | null }>;
    };
  };
  assert.equal(simBody.data.rowsExposed, 0);
  assert.equal(simBody.data.piiFields, 0);
  assert.ok(simBody.data.summary.matchedOverlap > 0);
  assert.ok(simBody.data.summary.suppressedSegmentsCount >= 2);
  for (const s of simBody.data.segments) {
    if (s.suppressed) {
      assert.equal(s.matchedCount, null);
      assert.equal(s.topic, "suppressed");
    }
  }

  // H-11: HIPAA-DeID enforces DP enabled and k >= 100
  const hipaaFail = await fetchImpl("http://ftdp.local/v1/clean-rooms", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": brandKey },
    body: JSON.stringify({
      name: "Bad HIPAA Room",
      complianceProfile: "HIPAA-DeID",
      minCohortSize: 25,
      differentialPrivacyEnabled: false,
    }),
  });
  assert.equal(hipaaFail.status, 400);

  // Create real clean room with US-CCPA floor (k=25) and tight DP budget (1.0 total, 0.5/query => 2 jobs, 3rd -> 429)
  const createRes = await fetchImpl("http://ftdp.local/v1/clean-rooms", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": brandKey },
    body: JSON.stringify({
      name: "Q4 Retail Media Clean Room",
      template: "retail_media_attribution",
      complianceProfile: "US-CCPA",
      minCohortSize: 25,
      differentialPrivacyEnabled: true,
      epsilonPerQuery: 0.5,
      maxEpsilonBudget: 1.0,
      approvedAlgorithms: ["audience_overlap", "conversion_attribution"],
    }),
  });
  assert.equal(createRes.status, 201);
  const room = (await createRes.json()) as { data: { id: string; onChainPlan: { maxEpsilonBps: number } } };
  const roomId = room.data.id;
  assert.ok(room.data.onChainPlan.maxEpsilonBps <= 65000);

  // H-12: Reject raw email, nested objects, extra keys, phone numbers, and sha256("")
  for (const badRow of [
    { keyHash: sha256Hex("ok"), email: "raw@example.com", segment: "test", topic: "test" },
    { keyHash: sha256Hex("ok"), segment: "test", topic: "test", meta: { nested: "secret" } },
    { keyHash: sha256Hex("ok"), segment: "555-123-4567", topic: "test" },
    { keyHash: sha256Hex(""), segment: "test", topic: "test" },
    { keyHash: sha256Hex("ok"), segment: "test", topic: "test", unexpectedField: "x" },
  ]) {
    const res = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${roomId}/datasets`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-ftdp-agent-key": brandKey },
      body: JSON.stringify({ name: "Bad Upload", hashedRows: [badRow] }),
    });
    assert.equal(res.status, 400);
  }

  // H-14 + M-20: Invite with restrictedTo blocks wrong identity & upgrades auditor -> analyst cleanly
  const restrictedInvRes = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${roomId}/invites`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": brandKey },
    body: JSON.stringify({ role: "auditor", restrictedTo: "analyst_us" }),
  });
  assert.equal(restrictedInvRes.status, 201);
  const restrictedInv = (await restrictedInvRes.json()) as { inviteCode: string };

  const wrongJoin = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${roomId}/join`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": pubKey },
    body: JSON.stringify({ inviteCode: restrictedInv.inviteCode }),
  });
  assert.equal(wrongJoin.status, 403);

  const okAuditJoin = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${roomId}/join`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": analystKey },
    body: JSON.stringify({ inviteCode: restrictedInv.inviteCode }),
  });
  assert.equal(okAuditJoin.status, 200);

  // Upgrade analyst_us from auditor -> analyst using a second invite
  const analystInvRes = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${roomId}/invites`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": brandKey },
    body: JSON.stringify({ role: "analyst" }),
  });
  const analystInv = (await analystInvRes.json()) as { inviteCode: string };
  const upgradeJoin = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${roomId}/join`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": analystKey },
    body: JSON.stringify({ inviteCode: analystInv.inviteCode }),
  });
  assert.equal(upgradeJoin.status, 200);

  // Invite publisher partner as contributor
  const pubInvRes = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${roomId}/invites`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": brandKey },
    body: JSON.stringify({ role: "contributor" }),
  });
  const { inviteCode: pubCode } = (await pubInvRes.json()) as { inviteCode: string };
  assert.equal(
    (
      await fetchImpl(`http://ftdp.local/v1/clean-rooms/${roomId}/join`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-ftdp-agent-key": pubKey },
        body: JSON.stringify({ inviteCode: pubCode }),
      })
    ).status,
    200
  );

  // Upload Brand hashed cohort (30 runners + 28 home + 8 niche VIPs) & Publisher cohort
  const makeRows = (prefix: string, seg: string, topic: string, count: number, rev: number) =>
    Array.from({ length: count }, (_, i) => ({
      keyHash: sha256Hex(`${prefix}-${i}`),
      segment: seg,
      topic,
      converted: i % 5 === 0,
      revenueUsdc: rev,
      dwellSeconds: 70,
      scrollPct: 85,
    }));

  const brandRows = [
    ...makeRows("runner", "runners", "running-shoes", 30, 150),
    ...makeRows("home", "homebuyers", "real-estate", 28, 300),
    ...makeRows("niche", "niche-vip", "luxury", 8, 900),
  ];
  const pubRows = [
    ...makeRows("runner", "runners", "running-shoes", 30, 0),
    ...makeRows("home", "homebuyers", "real-estate", 28, 0),
    ...makeRows("niche", "niche-vip", "luxury", 8, 0),
  ];

  const ds1 = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${roomId}/datasets`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": brandKey },
    body: JSON.stringify({ name: "Brand CRM", partnerLabel: "US Brand", hashedRows: brandRows }),
  });
  assert.equal(ds1.status, 201);

  // M-17: 1-dataset self-join rejected with 400
  const selfJoin = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${roomId}/jobs`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": brandKey },
    body: JSON.stringify({ algorithm: "audience_overlap" }),
  });
  assert.equal(selfJoin.status, 400);

  const ds2 = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${roomId}/datasets`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": pubKey },
    body: JSON.stringify({ name: "Publisher Audience", partnerLabel: "News Co", hashedRows: pubRows }),
  });
  assert.equal(ds2.status, 201);

  // C-4: Contributor (non-analyst) cannot execute jobs to drain DP budget
  const contribJob = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${roomId}/jobs`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": pubKey },
    body: JSON.stringify({ algorithm: "audience_overlap" }),
  });
  assert.equal(contribJob.status, 403);

  // Unapproved algorithm rejected with 403
  const badAlgo = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${roomId}/jobs`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": analystKey },
    body: JSON.stringify({ algorithm: "ai_rag_feature_summary" }),
  });
  assert.equal(badAlgo.status, 403);

  // Job 1 succeeds: complementary suppression hides niche-vip AND next smallest cohort (homebuyers), masking names!
  const j1 = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${roomId}/jobs`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": brandKey },
    body: JSON.stringify({ algorithm: "audience_overlap" }),
  });
  assert.equal(j1.status, 200);
  const j1Body = (await j1.json()) as {
    data: {
      rowsExposed: number;
      piiFields: number;
      summary: { suppressedSegmentsCount: number };
      attestation: { attestationSignature?: string };
      segments: Array<{ segment: string; topic: string; suppressed: boolean; matchedCount: number | null }>;
    };
  };
  assert.equal(j1Body.data.rowsExposed, 0);
  assert.equal(j1Body.data.piiFields, 0);
  assert.ok(j1Body.data.attestation.attestationSignature && j1Body.data.attestation.attestationSignature.length === 64);
  assert.equal(j1Body.data.summary.suppressedSegmentsCount, 2);
  assert.equal(j1Body.data.segments.some((s) => s.segment === "niche-vip"), false);

  // Job 2 executed by upgraded analyst_us consumes remaining ε budget (1.0 / 1.0)
  const j2 = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${roomId}/jobs`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": analystKey },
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

  // Pause clean room via new /status endpoint
  const pauseRes = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${roomId}/status`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": brandKey },
    body: JSON.stringify({ active: false }),
  });
  assert.equal(pauseRes.status, 200);

  // Audit log records exactly 2 completed executions with monotonic job_1/job_2
  const auditRes = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${roomId}/audit`, {
    headers: { "x-ftdp-agent-key": brandKey },
  });
  assert.equal(auditRes.status, 200);
  const auditBody = (await auditRes.json()) as { data: Array<{ jobId: string }> };
  assert.equal(auditBody.data.length, 2);
  assert.deepEqual(
    auditBody.data.map((e) => e.jobId),
    ["job_2", "job_1"]
  );
});

test("Clean Room zero revenueUsdc is never fabricated as $120 & replica mode allows /simulate", async () => {
  const rowsA = Array.from({ length: 30 }, (_, i) => ({
    keyHash: sha256Hex(`zero-${i}`),
    segment: "seg-a",
    topic: "topic-a",
    converted: true,
    revenueUsdc: 0,
  }));
  const rowsB = Array.from({ length: 30 }, (_, i) => ({
    keyHash: sha256Hex(`zero-${i}`),
    segment: "seg-a",
    topic: "topic-a",
  }));
  const out = executeCleanRoomAlgorithm({
    roomId: "test_zero_rev",
    datasets: [
      {
        dataset: { id: "a", name: "A", partnerId: "pa", partnerLabel: "PA", kind: "hashed_cohort", rowCount: 30, distinctKeys: 30, topics: ["topic-a"], uploadedAt: 1 },
        rows: rowsA,
      },
      {
        dataset: { id: "b", name: "B", partnerId: "pb", partnerLabel: "PB", kind: "hashed_cohort", rowCount: 30, distinctKeys: 30, topics: ["topic-a"], uploadedAt: 1 },
        rows: rowsB,
      },
    ],
    algorithm: "conversion_attribution",
    minCohortSize: 10,
    differentialPrivacyEnabled: false,
    epsilon: 0.5,
    priceUsdc: 25,
    nowSec: 1735689600,
  });
  assert.equal(out.summary.attributedRevenueUsdc, 0);

  // Replica mode allows stateless POST /v1/clean-rooms/simulate
  const prevMode = process.env.FTDP_FEDERATED_MODE;
  process.env.FTDP_FEDERATED_MODE = "replica";
  try {
    const { fetchImpl } = makeAuthServer();
    const res = await fetchImpl("http://ftdp.local/v1/clean-rooms/simulate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ algorithm: "audience_overlap", minCohortSize: 50 }),
    });
    assert.equal(res.status, 200);
  } finally {
    if (prevMode === undefined) delete process.env.FTDP_FEDERATED_MODE;
    else process.env.FTDP_FEDERATED_MODE = prevMode;
  }
});

test("Sprint 4 regressions: H-NEW-1..4, unbilled receipt isolation, duplicate-role invite & DELETE lifecycle", async () => {
  const { store, apiKey, fetchImpl } = makeAuthServer();
  const ag = ensureAgenticState(store);

  // H-NEW-1: Tenant-scoped manage:union key MUST NOT satisfy global isNodeOperator routes
  const orgAdminKey = await createAgentKey(fetchImpl, apiKey, "Org Admin", "org_s4_alpha", [
    "read:catalog",
    "query:union",
    "write:signals",
    "manage:union",
  ]);
  const otherOrgKey = await createAgentKey(fetchImpl, apiKey, "Unrelated Org", "org_s4_other", [
    "read:catalog",
    "query:union",
  ]);
  const killAttempt = await fetchImpl("http://ftdp.local/v1/agents/kill-switch", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": orgAdminKey },
    body: JSON.stringify({ active: true }),
  });
  assert.equal(killAttempt.status, 403);

  // H-NEW-2: EVM creator+salt ID derivation & EIP-compliant onChainInviteHash
  const evmWallet = ethers.Wallet.createRandom();
  const recipientAddr = ethers.Wallet.createRandom().address;
  const evmJwt = signJwt(
    { wallet: evmWallet.address.toLowerCase(), exp: Math.floor(Date.now() / 1000) + 3600 },
    "test-jwt-secret-enterprise-rooms"
  );

  const salt = "0x" + "12".repeat(32);
  const pduRes = await fetchImpl("http://ftdp.local/v1/private-unions", {
    method: "POST",
    headers: { "Content-Type": "application/json", authorization: `Bearer ${evmJwt}` },
    body: JSON.stringify({ name: "EVM Bound Union", salt }),
  });
  assert.equal(pduRes.status, 201);
  const pduData = (await pduRes.json()) as {
    data: { id: string; ownerId?: string; onChainPlan: { unionIdBytes32: string; unionIdDerivedFromCreator?: boolean; salt?: string } };
  };
  const expectedUnionId = ethers.solidityPackedKeccak256(["address", "bytes32"], [evmWallet.address, salt]);
  assert.equal(pduData.data.onChainPlan.unionIdBytes32, expectedUnionId);
  assert.equal(pduData.data.onChainPlan.unionIdDerivedFromCreator, true);
  assert.equal(pduData.data.onChainPlan.salt, salt);
  assert.ok(pduData.data.ownerId, "Owner view must include ownerId for client owner-removal guard");

  // Invite WITH EVM restrictedTo emits AbiCoder(bytes32,address,string) hash; WITHOUT emits null
  const evmInvRes = await fetchImpl(`http://ftdp.local/v1/private-unions/${pduData.data.id}/invites`, {
    method: "POST",
    headers: { "Content-Type": "application/json", authorization: `Bearer ${evmJwt}` },
    body: JSON.stringify({ role: "buyer", restrictedTo: recipientAddr }),
  });
  assert.equal(evmInvRes.status, 201);
  const evmInv = (await evmInvRes.json()) as { inviteCode: string; onChainInviteHash: string | null };
  assert.equal(
    evmInv.onChainInviteHash,
    ethers.keccak256(
      ethers.AbiCoder.defaultAbiCoder().encode(
        ["bytes32", "address", "string"],
        [expectedUnionId, ethers.getAddress(recipientAddr), evmInv.inviteCode]
      )
    )
  );
  const nullInvRes = await fetchImpl(`http://ftdp.local/v1/private-unions/${pduData.data.id}/invites`, {
    method: "POST",
    headers: { "Content-Type": "application/json", authorization: `Bearer ${evmJwt}` },
    body: JSON.stringify({ role: "buyer" }),
  });
  const nullInv = (await nullInvRes.json()) as { inviteCode: string; onChainInviteHash: string | null };
  assert.equal(nullInv.onChainInviteHash, null);

  // Non-burning duplicate-role join check: owner already holds member+buyer -> 409 and code still usable by another caller
  const dupJoin = await fetchImpl(`http://ftdp.local/v1/private-unions/${pduData.data.id}/join`, {
    method: "POST",
    headers: { "Content-Type": "application/json", authorization: `Bearer ${evmJwt}` },
    body: JSON.stringify({ inviteCode: nullInv.inviteCode }),
  });
  assert.equal(dupJoin.status, 409);
  const realJoin = await fetchImpl(`http://ftdp.local/v1/private-unions/${pduData.data.id}/join`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": otherOrgKey },
    body: JSON.stringify({ inviteCode: nullInv.inviteCode }),
  });
  assert.equal(realJoin.status, 200);

  // H-NEW-3 + M-API-3 + M-API-4: string flags "0" & revoked userFlags & distinct-user k>=5 + privateUnionReceipts isolation
  const depId = "dep_s4_test";
  store.state.deployments[depId] = {
    id: depId,
    organizationId: "org_s4_alpha",
    name: "Sprint 4 Test Site",
    adminAddress: evmWallet.address,
    ownerVerifiedWallet: evmWallet.address.toLowerCase(),
    flags: [],
    createdAt: 1700000000,
  };
  store.state.userFlags[depId] = {};
  store.state.anonRecords[depId] = [];
  const pushRec = (uidSeed: string, topic: string, flags: string, overrideUserFlag?: string) => {
    const uidHash = "0x" + sha256Hex(uidSeed);
    store.state.anonRecords[depId].push({
      meta: {
        recordId: `rec_${uidSeed}_${topic}`,
        deploymentId: depId,
        uidHash,
        timestamp: 1700000100,
        schemaVersion: "1.0.0",
      },
      flags,
      anon: { topic },
    });
    store.state.userFlags[depId][uidHash.toLowerCase()] = overrideUserFlag ?? flags;
    store.invalidateMerkleCache(depId);
  };
  // 5 distinct valid users on "valid-topic", 1 user with 6 events on "single-user-topic", 1 revoked flags:"0", 1 revoked userFlags:"0"
  for (let i = 0; i < 5; i++) pushRec(`valid-${i}`, "valid-topic", "1");
  for (let i = 0; i < 6; i++) pushRec("same-user", "single-user-topic", "1");
  pushRec("rev-inline", "valid-topic", "0");
  pushRec("rev-override", "valid-topic", "1", "0");
  store.state.anonRecords[depId].push({
    meta: { recordId: "rec_force", deploymentId: depId, uidHash: "0x" + sha256Hex("forced-rev"), timestamp: 1700000100, schemaVersion: "1.0.0" },
    flags: "1",
    anon: { topic: "valid-topic" },
  });
  ag.forcedRevocations = [
    {
      id: "fr_1",
      unionId: "*",
      userPubkeyHash: "0x" + sha256Hex("pk"),
      consentHash: "0x" + sha256Hex("forced-rev"),
      timestampIso: "2026-12-23T00:00:00.000Z",
      nonce: "0123456789abcdef",
      source: "api",
      ingestedAt: 1700000100,
    },
  ];
  await fetchImpl(`http://ftdp.local/v1/private-unions/${pduData.data.id}/allowlist`, {
    method: "POST",
    headers: { "Content-Type": "application/json", authorization: `Bearer ${evmJwt}` },
    body: JSON.stringify({ addDeploymentId: depId }),
  });

  const qRes = await fetchImpl(`http://ftdp.local/v1/private-unions/${pduData.data.id}/query`, {
    method: "POST",
    headers: { authorization: `Bearer ${evmJwt}` },
  });
  assert.equal(qRes.status, 200);
  const qJson = (await qRes.json()) as {
    data: { totalEvents: number; topTopics: Array<{ topic: string; events: number }> };
    receipt: { receiptId: string };
  };
  assert.equal(qJson.data.topTopics.some((t) => t.topic === "single-user-topic"), false, "single-user topic must be suppressed");
  // Receipt stored strictly in privateUnionReceipts, NOT ag.receipts
  assert.equal(Object.hasOwn(ag.receipts, qJson.receipt.receiptId), false);
  assert.equal(Object.hasOwn(ag.privateUnionReceipts || {}, qJson.receipt.receiptId), true);

  // M-API-2: unrelated authenticated org gets redacted receipt; union owner sees full receipt
  const strangerKey = await createAgentKey(fetchImpl, apiKey, "Stranger", "org_s4_stranger", ["read:catalog"]);
  const rcptStranger = (await (await fetchImpl(`http://ftdp.local/v1/receipts/${qJson.receipt.receiptId}`, {
    headers: { "x-ftdp-agent-key": strangerKey },
  })).json()) as { redacted?: boolean; receipt: { buyerActorId?: string } };
  assert.equal(rcptStranger.redacted, true);
  assert.equal(rcptStranger.receipt.buyerActorId, undefined);
  const rcptOwner = (await (await fetchImpl(`http://ftdp.local/v1/receipts/${qJson.receipt.receiptId}`, {
    headers: { authorization: `Bearer ${evmJwt}` },
  })).json()) as { redacted?: boolean; receipt: { buyerActorId?: string } };
  assert.equal(rcptOwner.redacted, undefined);
  assert.ok(rcptOwner.receipt.buyerActorId);

  // DELETE private union works for owner and rejects non-owner
  const badDelPdu = await fetchImpl(`http://ftdp.local/v1/private-unions/${pduData.data.id}`, {
    method: "DELETE",
    headers: { "x-ftdp-agent-key": orgAdminKey },
  });
  assert.equal(badDelPdu.status, 403);
  const okDelPdu = await fetchImpl(`http://ftdp.local/v1/private-unions/${pduData.data.id}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${evmJwt}` },
  });
  assert.equal(okDelPdu.status, 200);

  // H-NEW-4: Cross-room content-hash DP budget monotonicity & dp:false downgrade block
  const pubKey = await createAgentKey(fetchImpl, apiKey, "Pub S4", "org_s4_pub", ["read:catalog", "query:union", "write:signals", "manage:union"]);
  const r1 = (await (await fetchImpl("http://ftdp.local/v1/clean-rooms", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": orgAdminKey },
    body: JSON.stringify({
      name: "DP Room Strict",
      complianceProfile: "US-CCPA",
      minCohortSize: 25,
      differentialPrivacyEnabled: true,
      epsilonPerQuery: 0.5,
      maxEpsilonBudget: 0.5,
    }),
  })).json()) as { data: { id: string } };
  const pubInv = (await (await fetchImpl(`http://ftdp.local/v1/clean-rooms/${r1.data.id}/invites`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": orgAdminKey },
    body: JSON.stringify({ role: "contributor" }),
  })).json()) as { inviteCode: string };
  await fetchImpl(`http://ftdp.local/v1/clean-rooms/${r1.data.id}/join`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": pubKey },
    body: JSON.stringify({ inviteCode: pubInv.inviteCode }),
  });
  const cohortA = Array.from({ length: 30 }, (_, i) => ({
    keyHash: sha256Hex(`s4-a-${i}`),
    segment: "runners",
    topic: "shoes",
    converted: i % 2 === 0,
    revenueUsdc: 100,
  }));
  const cohortB = Array.from({ length: 30 }, (_, i) => ({
    keyHash: sha256Hex(`s4-a-${i}`),
    segment: "runners",
    topic: "shoes",
  }));
  await fetchImpl(`http://ftdp.local/v1/clean-rooms/${r1.data.id}/datasets`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": orgAdminKey },
    body: JSON.stringify({ name: "Cohort A", hashedRows: cohortA }),
  });
  await fetchImpl(`http://ftdp.local/v1/clean-rooms/${r1.data.id}/datasets`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": pubKey },
    body: JSON.stringify({ name: "Cohort B", hashedRows: cohortB }),
  });
  assert.equal(
    (await fetchImpl(`http://ftdp.local/v1/clean-rooms/${r1.data.id}/jobs`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-ftdp-agent-key": orgAdminKey },
      body: JSON.stringify({ algorithm: "audience_overlap", datasetIds: ["only-one"] }),
    })).status,
    400
  );
  assert.equal(
    (await fetchImpl(`http://ftdp.local/v1/clean-rooms/${r1.data.id}/jobs`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-ftdp-agent-key": orgAdminKey },
      body: JSON.stringify({ algorithm: "audience_overlap" }),
    })).status,
    200
  );

  // Re-uploading the exact same hashed cohort into a second DP-OFF room is rejected 403 dp_downgrade_forbidden
  const r2 = (await (await fetchImpl("http://ftdp.local/v1/clean-rooms", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": orgAdminKey },
    body: JSON.stringify({
      name: "No DP Room",
      complianceProfile: "US-CCPA",
      minCohortSize: 25,
      differentialPrivacyEnabled: false,
    }),
  })).json()) as { data: { id: string } };
  const pubInv2 = (await (await fetchImpl(`http://ftdp.local/v1/clean-rooms/${r2.data.id}/invites`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": orgAdminKey },
    body: JSON.stringify({ role: "contributor" }),
  })).json()) as { inviteCode: string };
  await fetchImpl(`http://ftdp.local/v1/clean-rooms/${r2.data.id}/join`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": pubKey },
    body: JSON.stringify({ inviteCode: pubInv2.inviteCode }),
  });
  await fetchImpl(`http://ftdp.local/v1/clean-rooms/${r2.data.id}/datasets`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": orgAdminKey },
    body: JSON.stringify({ name: "Cohort A Copy", hashedRows: cohortA }),
  });
  await fetchImpl(`http://ftdp.local/v1/clean-rooms/${r2.data.id}/datasets`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": pubKey },
    body: JSON.stringify({ name: "Cohort B Copy", hashedRows: cohortB }),
  });
  const downgradeRes = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${r2.data.id}/jobs`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": orgAdminKey },
    body: JSON.stringify({ algorithm: "audience_overlap" }),
  });
  assert.equal(downgradeRes.status, 403);
  assert.ok(((await downgradeRes.json()) as { error: string }).error.includes("dp_downgrade_forbidden"));

  // DELETE clean room succeeds for owner
  const delRoom = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${r2.data.id}`, {
    method: "DELETE",
    headers: { "x-ftdp-agent-key": orgAdminKey },
  });
  assert.equal(delRoom.status, 200);

  // Uniform suppressionReason check when DP is off & 2 small cohorts exist
  const dpOffOut = executeCleanRoomAlgorithm({
    roomId: "test_uniform_reason",
    datasets: [
      {
        dataset: { id: "a", name: "A", partnerId: "pa", partnerLabel: "PA", kind: "hashed_cohort", rowCount: 30, distinctKeys: 30, topics: ["t"], uploadedAt: 1 },
        rows: [
          ...Array.from({ length: 28 }, (_, i) => ({ keyHash: sha256Hex(`u-big-${i}`), segment: "big", topic: "t" })),
          { keyHash: sha256Hex("u-s1"), segment: "s1", topic: "t" },
          { keyHash: sha256Hex("u-s2"), segment: "s2", topic: "t" },
        ],
      },
      {
        dataset: { id: "b", name: "B", partnerId: "pb", partnerLabel: "PB", kind: "hashed_cohort", rowCount: 30, distinctKeys: 30, topics: ["t"], uploadedAt: 1 },
        rows: [
          ...Array.from({ length: 28 }, (_, i) => ({ keyHash: sha256Hex(`u-big-${i}`), segment: "big", topic: "t" })),
          { keyHash: sha256Hex("u-s1"), segment: "s1", topic: "t" },
          { keyHash: sha256Hex("u-s2"), segment: "s2", topic: "t" },
        ],
      },
    ],
    algorithm: "audience_overlap",
    minCohortSize: 10,
    differentialPrivacyEnabled: false,
    epsilon: 0.5,
    priceUsdc: 10,
    nowSec: 1735689600,
  });
  const suppressedOnly = dpOffOut.segments.filter((s) => s.suppressed);
  assert.ok(suppressedOnly.length >= 3, "DP-off must complementarily suppress next cohort when suppressed sum < 2k");
  for (const s of suppressedOnly) {
    assert.equal(s.suppressionReason, "below_k_anonymity_threshold");
  }
});
