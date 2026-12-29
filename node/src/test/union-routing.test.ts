import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inferRelevantUnionIds, enrollDeploymentInRelevantUnions } from "../agentic/unionRouting";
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
