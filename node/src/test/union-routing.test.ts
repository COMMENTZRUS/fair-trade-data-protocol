import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inferRelevantUnionIds, enrollDeploymentInRelevantUnions } from "../agentic/unionRouting";
import { ensureDeploymentPrivateUnion } from "../agentic/enterpriseRooms";
import { signJwt } from "../auth";
import { FtdpStore } from "../store";
import { createFtdpServer } from "../server";

const CANONICAL_IDS = [
  "ftdp-panorama-behavioral-ad-union",
  "du_ai_training_verified",
  "du_topnews_crypto_pulse",
  "du_ugc_creator_trends",
  "du_ecommerce_shopping_intent",
];

function seedCanonicalUnions(store: FtdpStore) {
  for (const id of CANONICAL_IDS) {
    store.state.unions[id] = {
      id,
      name: id,
      chainMode: "solana",
      solana: {
        cluster: "mainnet-beta",
        programId: "5wHkEuLUCebJJ99fTbCqDJsHd6sY2ydfabcUTSb1y8uK",
        splitterPda: "5wHkEuLUCebJJ99fTbCqDJsHd6sY2ydfabcUTSb1y8uK",
        variant: "admin",
      },
      kind: "ADMIN_CONTROLLED",
      deploymentIds: [],
      createdAt: 1700000000,
    };
  }
}

test("inferRelevantUnionIds maps all 10 ecosystem sites to their relevant data unions", () => {
  const cases: Array<{ name: string; domain: string; expected: string[] }> = [
    {
      name: "Fair Trade Data",
      domain: "fairtradedata.org",
      expected: ["ftdp-panorama-behavioral-ad-union", "du_ai_training_verified", "du_topnews_crypto_pulse"],
    },
    {
      name: "Panorama Protocol",
      domain: "panoramaprotocol.com",
      expected: [
        "ftdp-panorama-behavioral-ad-union",
        "du_ai_training_verified",
        "du_topnews_crypto_pulse",
        "du_ecommerce_shopping_intent",
      ],
    },
    {
      name: "Comment Protocol",
      domain: "commentprotocol.com",
      expected: ["ftdp-panorama-behavioral-ad-union", "du_ai_training_verified", "du_ugc_creator_trends"],
    },
    {
      name: "Top News Network",
      domain: "topnews.network",
      expected: ["ftdp-panorama-behavioral-ad-union", "du_ai_training_verified", "du_topnews_crypto_pulse"],
    },
    {
      name: "Streamy Rocks",
      domain: "streamy.rocks",
      expected: ["ftdp-panorama-behavioral-ad-union", "du_ai_training_verified", "du_ugc_creator_trends"],
    },
    {
      name: "Streamy App",
      domain: "app.streamy.rocks",
      expected: ["ftdp-panorama-behavioral-ad-union", "du_ai_training_verified", "du_ugc_creator_trends"],
    },
    {
      name: "RateMyVideo",
      domain: "ratemyvideo.xyz",
      expected: ["ftdp-panorama-behavioral-ad-union", "du_ai_training_verified", "du_ugc_creator_trends"],
    },
    {
      name: "RateMyMusic",
      domain: "ratemy.music",
      expected: ["ftdp-panorama-behavioral-ad-union", "du_ai_training_verified", "du_ugc_creator_trends"],
    },
    {
      name: "Unstoppable Code",
      domain: "unstoppablecode.com",
      expected: [
        "ftdp-panorama-behavioral-ad-union",
        "du_ai_training_verified",
        "du_topnews_crypto_pulse",
        "du_ecommerce_shopping_intent",
      ],
    },
    {
      name: "Floor Guardians",
      domain: "floorguardians.com",
      expected: [
        "ftdp-panorama-behavioral-ad-union",
        "du_ai_training_verified",
        "du_topnews_crypto_pulse",
        "du_ecommerce_shopping_intent",
      ],
    },
  ];

  for (const tc of cases) {
    const got = inferRelevantUnionIds({ name: tc.name, domain: tc.domain }).sort();
    assert.deepEqual(got, [...tc.expected].sort(), `Mismatch for ${tc.domain}`);
  }
});

test("POST /api/v1/deployments auto-enrolls relevant unions unless opted out, and domain verify enrolls too", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ftdp-union-routing-"));
  const store = new FtdpStore(tmpDir);
  try {
    seedCanonicalUnions(store);
    const dnsZone = new Map<string, string[][]>();
    const server = createFtdpServer({
      store,
      txtResolver: async (host) => dnsZone.get(host) || [],
    });

    store.state.organizations["org-test"] = {
      id: "org-test",
      name: "Test Org",
      adminAddress: "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui",
      createdAt: 1700000000,
    };

    // 1. Default auto-enrollment (no unionId / unionIds supplied)
    const autoDepId = "0x" + "11".repeat(32);
    const autoRes = await server.fetchImpl("http://ftdp.local/api/v1/deployments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: autoDepId,
        organizationId: "org-test",
        name: "Indie Shop Store",
        domain: "indieshop.example",
        adminAddress: "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui",
        flags: [{ bit: 1, name: "Analytics", description: "Anonymous analytics" }],
      }),
    });
    assert.equal(autoRes.status, 201);
    const autoBody = (await autoRes.json()) as { enrolledUnionIds: string[] };
    assert.deepEqual(
      autoBody.enrolledUnionIds.sort(),
      ["du_ai_training_verified", "du_ecommerce_shopping_intent", "ftdp-panorama-behavioral-ad-union"]
    );

    // 2. Opt-out via explicit empty unionIds, then DNS verify enriches by verified domain name
    const optOutDepId = "0x" + "22".repeat(32);
    const optOutRes = await server.fetchImpl("http://ftdp.local/api/v1/deployments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: optOutDepId,
        organizationId: "org-test",
        name: "Studio Site",
        adminAddress: "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui",
        unionIds: [],
        flags: [{ bit: 1, name: "Analytics", description: "Anonymous analytics" }],
      }),
    });
    assert.equal(optOutRes.status, 201);
    const optOutBody = (await optOutRes.json()) as { enrolledUnionIds: string[] };
    assert.deepEqual(optOutBody.enrolledUnionIds, []);

    // Add domain challenge + verify -> explicit unionIds: [] opt-out MUST persist (autoEnrollUnions: false)
    const domRes = await server.fetchImpl(`http://ftdp.local/api/v1/deployments/${optOutDepId}/domains`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ domain: "videoclips.example" }),
    });
    const domData = ((await domRes.json()) as { data: { txtHost: string; txtValue: string } }).data;
    dnsZone.set(domData.txtHost, [[domData.txtValue]]);
    const verRes = await server.fetchImpl(`http://ftdp.local/api/v1/deployments/${optOutDepId}/domains/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ domain: "videoclips.example" }),
    });
    assert.equal(verRes.status, 200);
    const verBody = (await verRes.json()) as { enrolledUnionIds: string[] };
    assert.deepEqual(verBody.enrolledUnionIds, []);

    // Non-opted-out site still auto-enrolls matching unions on DNS domain verify
    const verifyEnrollDepId = "0x" + "44".repeat(32);
    const veCreate = await server.fetchImpl("http://ftdp.local/api/v1/deployments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: verifyEnrollDepId,
        organizationId: "org-test",
        name: "Studio Site",
        adminAddress: "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui",
        flags: [{ bit: 1, name: "Analytics", description: "Anonymous analytics" }],
      }),
    });
    assert.equal(veCreate.status, 201);
    const veDomRes = await server.fetchImpl(`http://ftdp.local/api/v1/deployments/${verifyEnrollDepId}/domains`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ domain: "videoclips.example" }),
    });
    const veDomData = ((await veDomRes.json()) as { data: { txtHost: string; txtValue: string } }).data;
    dnsZone.set(veDomData.txtHost, [[veDomData.txtValue]]);
    const veVerRes = await server.fetchImpl(`http://ftdp.local/api/v1/deployments/${verifyEnrollDepId}/domains/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ domain: "videoclips.example" }),
    });
    assert.equal(veVerRes.status, 200);
    const veVerBody = (await veVerRes.json()) as { enrolledUnionIds: string[] };
    assert.deepEqual(
      veVerBody.enrolledUnionIds.sort(),
      ["du_ai_training_verified", "du_ugc_creator_trends", "ftdp-panorama-behavioral-ad-union"]
    );

    // 3. Idempotency check
    const second = enrollDeploymentInRelevantUnions(store, verifyEnrollDepId, { domain: "videoclips.example" });
    assert.equal(second.changed, false);

    // 4. Explicit autoEnrollUnions: false opt-out persists and blocks enrollment
    const hardOptOutId = "0x" + "33".repeat(32);
    store.state.deployments[hardOptOutId] = {
      id: hardOptOutId,
      organizationId: "org-test",
      name: "Opted Out News Shop",
      adminAddress: "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui",
      flags: [],
      createdAt: 1700000000,
      autoEnrollUnions: false,
    } as any;
    const hardRes = enrollDeploymentInRelevantUnions(store, hardOptOutId, { domain: "cryptoshop.example" });
    assert.deepEqual(hardRes, { enrolledUnionIds: [], changed: false });
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("inferRelevantUnionIds avoids substring false positives", () => {
  const falsePositiveHosts = [
    "definition.example",
    "intermediate.example",
    "nftables.org",
    "tokenizer.dev",
    "workshop.example",
    "restore.example",
    "merchant.example",
    "productivity.example",
    "upstream.example",
    "microfilm.example",
    "preview.example",
  ];
  for (const host of falsePositiveHosts) {
    const got = inferRelevantUnionIds({ name: host.split(".")[0], domain: host }).sort();
    assert.deepEqual(
      got,
      ["du_ai_training_verified", "ftdp-panorama-behavioral-ad-union"],
      `Unexpected category union match for ${host}: ${got.join(", ")}`
    );
  }
});

test("every website signup (including Free Tier & autoEnrollUnions:false) auto-creates a Private Data Union", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ftdp-auto-pdu-"));
  const store = new FtdpStore(tmpDir);
  try {
    seedCanonicalUnions(store);
    const jwtSecret = "auto-pdu-test-secret-0123456789abcdef";
    const server = createFtdpServer({
      store,
      apiKey: "auto-pdu-admin-key",
      jwtSecret,
      txtResolver: async (_host) => [["ftdp-verify=ok"]],
    });

    const exp = Math.floor(Date.now() / 1000) + 3600;
    const privyOwnerToken = signJwt(
      { authProvider: "privy", privyUserId: "did:privy:owner-free-1", exp },
      jwtSecret
    );
    const strangerToken = signJwt(
      { authProvider: "privy", privyUserId: "did:privy:stranger-1", exp },
      jwtSecret
    );

    // 1. Free-tier Privy email signup (zero wallet) with autoEnrollUnions:false STILL gets its own Private Data Union
    const depId = "0x" + "aa".repeat(32);
    const createRes = await server.fetchImpl("http://ftdp.local/api/v1/deployments", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${privyOwnerToken}`,
      },
      body: JSON.stringify({
        id: depId,
        organizationId: "org-free-bakery",
        name: "Corner Bakery",
        autoEnrollUnions: false,
        flags: [],
      }),
    });
    assert.equal(createRes.status, 201);
    const createJson = (await createRes.json()) as {
      enrolledUnionIds: string[];
      privateUnion: {
        id: string;
        name: string;
        myRole: string;
        autoCreated: boolean;
        autoCreatedForDeploymentId: string;
        deploymentIds: string[];
      };
    };
    assert.deepEqual(createJson.enrolledUnionIds, [], "public union opt-out stays respected");
    assert.ok(createJson.privateUnion, "privateUnion must be auto-created on signup");
    assert.equal(createJson.privateUnion.myRole, "owner");
    assert.equal(createJson.privateUnion.autoCreated, true);
    assert.equal(createJson.privateUnion.autoCreatedForDeploymentId, depId);
    assert.deepEqual(createJson.privateUnion.deploymentIds, [depId]);
    assert.equal(createJson.privateUnion.name, "Corner Bakery Private Data Union");

    const pduId = createJson.privateUnion.id;

    // 2. Owner sees it via GET /v1/private-unions and can add a Pixel ID; stranger is rejected (403)
    const listOwner = (await (
      await server.fetchImpl("http://ftdp.local/v1/private-unions", {
        headers: { Authorization: `Bearer ${privyOwnerToken}` },
      })
    ).json()) as { data: Array<{ id: string; myRole: string; autoCreated: boolean }> };
    assert.equal(listOwner.data.length, 1);
    assert.equal(listOwner.data[0].id, pduId);
    assert.equal(listOwner.data[0].myRole, "owner");
    assert.equal(listOwner.data[0].autoCreated, true);

    const strangerDetail = await server.fetchImpl(`http://ftdp.local/v1/private-unions/${pduId}`, {
      headers: { Authorization: `Bearer ${strangerToken}` },
    });
    assert.equal(strangerDetail.status, 403);

    const addPixel = await server.fetchImpl(`http://ftdp.local/v1/private-unions/${pduId}/pixels`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${privyOwnerToken}`,
      },
      body: JSON.stringify({
        network: "meta",
        pixelId: "123456789012345",
        label: "Bakery Meta Pixel",
      }),
    });
    assert.equal(addPixel.status, 201);

    // 3. Registering a domain updates autoCreatedDomain without creating duplicates
    const domRes = await server.fetchImpl(`http://ftdp.local/api/v1/deployments/${depId}/domains`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${privyOwnerToken}`,
      },
      body: JSON.stringify({ domain: "cornerbakery.example" }),
    });
    assert.equal(domRes.status, 201);
    const domBody = (await domRes.json()) as { privateUnionId: string };
    assert.equal(domBody.privateUnionId, pduId);

    const listAfterDom = (await (
      await server.fetchImpl("http://ftdp.local/v1/private-unions", {
        headers: { Authorization: `Bearer ${privyOwnerToken}` },
      })
    ).json()) as { data: Array<{ id: string; autoCreatedDomain?: string }> };
    assert.equal(listAfterDom.data.length, 1);
    assert.equal(listAfterDom.data[0].autoCreatedDomain, "cornerbakery.example");

    // 4. Explicit DELETE marks privateUnionAutoDeleted so ensureDeploymentPrivateUnion won't resurrect it
    const delRes = await server.fetchImpl(`http://ftdp.local/v1/private-unions/${pduId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${privyOwnerToken}` },
    });
    assert.equal(delRes.status, 200);
    assert.equal(ensureDeploymentPrivateUnion(store, store.state.deployments[depId]), null);

    // 5. Auto-created site unions do NOT consume the manual 50-union per-owner quota
    const ag = store.state.agentic as { privateUnions: Record<string, unknown> };
    for (let i = 0; i < 50; i++) {
      const extraId = "0x" + (i + 1).toString(16).padStart(64, "0");
      store.state.deployments[extraId] = {
        id: extraId,
        organizationId: `org-extra-${i}`,
        name: `Extra Site ${i}`,
        adminAddress: "0x0000000000000000000000000000000000000000",
        ownerPrivyId: "did:privy:owner-free-1",
        flags: [],
        createdAt: 1700000000,
      };
      const ensured = ensureDeploymentPrivateUnion(store, store.state.deployments[extraId]);
      assert.ok(ensured?.created);
    }
    assert.ok(Object.keys(ag.privateUnions).length >= 50);
    const manualRes = await server.fetchImpl("http://ftdp.local/v1/private-unions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${privyOwnerToken}`,
      },
      body: JSON.stringify({ name: "Manual Partner Alliance" }),
    });
    assert.equal(manualRes.status, 201, "auto-created site unions must not exhaust manual quota");

    // 6. Deleting an unused website deployment cleans up its auto-created Private Data Union
    const cleanupDepId = "0x" + "bb".repeat(32);
    const cleanupCreate = (await (
      await server.fetchImpl("http://ftdp.local/api/v1/deployments", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${strangerToken}`,
        },
        body: JSON.stringify({
          id: cleanupDepId,
          organizationId: "org-temp-site",
          name: "Temp Site",
          flags: [],
        }),
      })
    ).json()) as { privateUnion: { id: string } };
    assert.ok(ag.privateUnions[cleanupCreate.privateUnion.id]);
    const delDep = await server.fetchImpl(`http://ftdp.local/api/v1/deployments/${cleanupDepId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${strangerToken}` },
    });
    assert.equal(delDep.status, 200);
    assert.equal(ag.privateUnions[cleanupCreate.privateUnion.id], undefined);
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
