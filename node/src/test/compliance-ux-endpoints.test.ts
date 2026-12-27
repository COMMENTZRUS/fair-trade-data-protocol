import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { createFtdpServer } from "../server";
import { FtdpStore } from "../store";
import { ensureAgenticState } from "../agentic/agenticStore";
import { signJwt } from "../auth";
import { PiiEnvelopeCrypto } from "../piiCrypto";

function contactHash(depId: string, email: string): string {
  return `0x${crypto
    .createHash("sha256")
    .update(`${depId}:contact:${email.trim().toLowerCase()}`, "utf8")
    .digest("hex")}`;
}

test("Compliance deployment-scoped webhooks, test ping, tenant isolation, and revocation certificate listing", async () => {
  const store = new FtdpStore();
  ensureAgenticState(store);
  const jwtSecret = "cmp-ux-endpoints-jwt-secret-123456";
  const nowSec = Math.floor(Date.now() / 1000);

  const ownerA = "did:privy:owner-a";
  const ownerB = "did:privy:owner-b";
  const jwtA = signJwt(
    { sub: ownerA, privyUserId: ownerA, authProvider: "privy", wallet: "0x1111111111111111111111111111111111111111", iat: nowSec, exp: nowSec + 3600 },
    jwtSecret
  );
  const jwtB = signJwt(
    { sub: ownerB, privyUserId: ownerB, authProvider: "privy", wallet: "0x2222222222222222222222222222222222222222", iat: nowSec, exp: nowSec + 3600 },
    jwtSecret
  );

  const depA = "dep_ux_site_a";
  const depB = "dep_ux_site_b";
  store.state.deployments[depA] = {
    id: depA,
    organizationId: "org_a",
    name: "site-a.example",
    adminAddress: "0x1111111111111111111111111111111111111111",
    ownerPrivyId: ownerA,
    flags: [],
    createdAt: nowSec,
  } as any;
  store.state.deployments[depB] = {
    id: depB,
    organizationId: "org_b",
    name: "site-b.example",
    adminAddress: "0x2222222222222222222222222222222222222222",
    ownerPrivyId: ownerB,
    flags: [],
    createdAt: nowSec,
  } as any;

  const deliveredUrls: Array<{ url: string; event: string; sig: string }> = [];
  const srv = createFtdpServer({
    store,
    apiKey: "cmp-ux-op-key",
    jwtSecret,
    piiCrypto: new PiiEnvelopeCrypto("cmp-ux-pii-key-32-bytes-1234567!"),
    nowSec: () => nowSec,
    outboundFetchOpts: {
      lookupAll: async () => [{ address: "93.184.216.34", family: 4 as const }],
      fetchImpl: (async (url: string | URL, init?: RequestInit) => {
        const hdrs = new Headers(init?.headers);
        deliveredUrls.push({
          url: String(url),
          event: hdrs.get("x-ftdp-event") || "",
          sig: hdrs.get("x-ftdp-signature") || "",
        });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch,
    },
  });

  const call = (method: string, path: string, headers: Record<string, string> = {}, body?: unknown) => {
    const lower: Record<string, string> = {};
    for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = v;
    return srv.handleRequest(
      method,
      path,
      { host: "api.fairtradedata.org", ...(body ? { "content-type": "application/json" } : {}), ...lower },
      body ? JSON.stringify(body) : "",
      "127.0.0.1"
    );
  };

  // 1. Owner A registers webhook & gets one-time secret
  const createA = await call(
    "POST",
    `/v1/compliance/deployments/${depA}/webhooks`,
    { Authorization: `Bearer ${jwtA}` },
    { url: "https://hooks.site-a.example/ftdp", events: ["compliance.opt_in_recorded", "compliance.revoked"] }
  );
  assert.equal(createA.status, 201);
  const whA = JSON.parse(createA.body).data;
  assert.ok(whA.secret.startsWith("whsec_"));

  // 2. Listing redacts secret; Owner B is blocked from reading/deleting Owner A's webhook
  const listA = JSON.parse((await call("GET", `/v1/compliance/deployments/${depA}/webhooks`, { Authorization: `Bearer ${jwtA}` })).body);
  assert.equal(listA.data.length, 1);
  assert.equal(listA.data[0].secret, undefined);
  assert.equal((await call("GET", `/v1/compliance/deployments/${depA}/webhooks`, { Authorization: `Bearer ${jwtB}` })).status, 403);
  assert.equal((await call("DELETE", `/v1/compliance/deployments/${depB}/webhooks/${whA.id}`, { Authorization: `Bearer ${jwtB}` })).status, 404);

  // 3. Test ping delivers signed HMAC payload
  const ping = await call("POST", `/v1/compliance/deployments/${depA}/webhooks/${whA.id}/test`, { Authorization: `Bearer ${jwtA}` });
  assert.equal(ping.status, 200);
  const pingJson = JSON.parse(ping.body);
  assert.equal(pingJson.ok, true);
  assert.ok(deliveredUrls[0].sig.startsWith("sha256="));

  // 4. Opt-in & revoke on site B does NOT fire site A's webhook; site A revoke fires it & produces live Deletion Certificate
  const optInB = await call("POST", "/v1/compliance/opt-ins", { Authorization: `Bearer ${jwtB}` }, {
    deploymentId: depB,
    subjectHash: contactHash(depB, "b@example.com"),
    email: "b@example.com",
    purposes: ["marketing_email"],
    jurisdiction: "GDPR",
  });
  assert.equal(optInB.status, 201);
  await call("POST", "/v1/compliance/revocations", { Authorization: `Bearer ${jwtB}` }, {
    deploymentId: depB,
    subjectHash: contactHash(depB, "b@example.com"),
  });
  assert.equal(deliveredUrls.length, 1, "Site A webhook must never receive Site B events");

  const hashA = contactHash(depA, "alice@site-a.example");
  assert.equal(
    (await call("POST", "/v1/compliance/opt-ins", { Authorization: `Bearer ${jwtA}` }, {
      deploymentId: depA,
      subjectHash: hashA,
      email: "alice@site-a.example",
      purposes: ["marketing_email"],
      jurisdiction: "GDPR",
    })).status,
    201
  );
  const revA = await call("POST", "/v1/compliance/revocations", { Authorization: `Bearer ${jwtA}` }, {
    deploymentId: depA,
    subjectHash: hashA,
  });
  assert.equal(revA.status, 200);
  assert.ok(deliveredUrls.some((d) => d.url === "https://hooks.site-a.example/ftdp" && d.event === "compliance.revoked"));

  const certsRes = await call("GET", `/v1/compliance/deployments/${depA}/revocations`, { Authorization: `Bearer ${jwtA}` });
  assert.equal(certsRes.status, 200);
  const certsJson = JSON.parse(certsRes.body);
  assert.equal(certsJson.certificates.length, 1);
  assert.equal(certsJson.certificates[0].certificateStatus, "complete");
  assert.ok(certsJson.certificates[0].timeline.length >= 1);

  // 5. Delete webhook cleanly
  assert.equal((await call("DELETE", `/v1/compliance/deployments/${depA}/webhooks/${whA.id}`, { Authorization: `Bearer ${jwtA}` })).status, 200);
});
