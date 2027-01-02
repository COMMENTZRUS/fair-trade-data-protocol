import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  deriveRegionCohortFromHeaders,
  describeSubregionCohort,
  resolveEnrichedRegionCohort,
} from "../agentic/privacyMath";
import { FtdpStore } from "../store";
import { createFtdpServer } from "../server";

test("deriveRegionCohortFromHeaders extracts validated US-<STATE> cohorts without reading IPs", () => {
  assert.equal(
    deriveRegionCohortFromHeaders({
      "x-vercel-ip-country": "us",
      "x-vercel-ip-country-region": "tx",
      "x-forwarded-for": "203.0.113.19",
    }),
    "US-TX"
  );
  assert.equal(
    deriveRegionCohortFromHeaders({
      "cf-ipcountry": "US",
      "cf-region-code": "FL",
    }),
    "US-FL"
  );
  // Unknown subdivision falls back safely to ISO-2 country
  assert.equal(
    deriveRegionCohortFromHeaders({
      "cf-ipcountry": "US",
      "cf-region-code": "99999",
    }),
    "US"
  );
  // Never overwrites explicit client subregion/timezone cohort
  assert.equal(resolveEnrichedRegionCohort("US-ET", "US-NY"), "US-ET");
  // Upgrades bare country cohort to edge state cohort
  assert.equal(resolveEnrichedRegionCohort("US", "US-CA"), "US-CA");
  assert.equal(resolveEnrichedRegionCohort(undefined, "US-NY"), "US-NY");
  // Disambiguates US-CT: edge CDN = Connecticut, browser tz = Central Time / CT
  assert.equal(describeSubregionCohort("US-CT", "edge_cdn")?.label, "Connecticut");
  assert.equal(describeSubregionCohort("US-CT", "edge_cdn")?.kind, "state");
  assert.equal(describeSubregionCohort("US-CT", "locale")?.kind, "timezone");
});

test("POST /records enriches US-<STATE> from edge headers and /analytics exposes byRegion + bySubregion", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ftdp-state-map-"));
  const store = new FtdpStore(path.join(dir, "state.json"));
  const srv = createFtdpServer({
    store,
    apiKey: "test-api-key-state-map",
    jwtSecret: "test-jwt-secret-32-chars-minimum!!",
  });
  try {
    const depId = "0x" + "55".repeat(32);
    const depRes = await srv.handleRequest(
      "POST",
      "/api/v1/deployments",
      {
        "x-ftdp-api-key": "test-api-key-state-map",
        "content-type": "application/json",
      },
      JSON.stringify({
        id: depId,
        organizationId: "org-state-test",
        name: "State Test Site",
        adminAddress: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
        payoutRail: "solana-usdc",
        payoutWallet: "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui",
        unionIds: [],
      }),
      "127.0.0.1"
    );
    assert.equal(depRes.status, 201);

    const makeRec = (recordId: string, uidHash: string, region?: string) => ({
      meta: {
        schemaVersion: "1.0.0",
        recordId,
        deploymentId: depId,
        uidHash,
        timestamp: Math.floor(Date.now() / 1000),
        source: "webSdk",
      },
      flags: "0x0000000000000000000000000000000000000000000000000000000000000001",
      anon: {
        event: "page_view",
        topic: "general",
        ...(region ? { region } : {}),
      },
    });

    const r1 = await srv.handleRequest(
      "POST",
      `/api/v1/deployments/${depId}/records`,
      {
        "x-ftdp-api-key": "test-api-key-state-map",
        "content-type": "application/json",
        "x-vercel-ip-country": "US",
        "x-vercel-ip-country-region": "TX",
      },
      JSON.stringify(makeRec("rec_tx_1", "0x" + "1".repeat(64))),
      "127.0.0.1"
    );
    assert.equal(r1.status, 201);

    const r2 = await srv.handleRequest(
      "POST",
      `/api/v1/deployments/${depId}/records`,
      {
        "x-ftdp-api-key": "test-api-key-state-map",
        "content-type": "application/json",
        "cf-ipcountry": "US",
        "cf-region-code": "FL",
      },
      JSON.stringify(makeRec("rec_fl_1", "0x" + "2".repeat(64), "US")),
      "127.0.0.1"
    );
    assert.equal(r2.status, 201);

    // Explicit timezone cohort preserved
    const r3 = await srv.handleRequest(
      "POST",
      `/api/v1/deployments/${depId}/records`,
      {
        "x-ftdp-api-key": "test-api-key-state-map",
        "content-type": "application/json",
        "cf-ipcountry": "US",
        "cf-region-code": "NY",
      },
      JSON.stringify(makeRec("rec_et_1", "0x" + "3".repeat(64), "US-ET")),
      "127.0.0.1"
    );
    assert.equal(r3.status, 201);

    // Edge CDN US-CT resolves to Connecticut (state), not Central Time
    const r4 = await srv.handleRequest(
      "POST",
      `/api/v1/deployments/${depId}/records`,
      {
        "x-ftdp-api-key": "test-api-key-state-map",
        "content-type": "application/json",
        "cf-ipcountry": "US",
        "cf-region-code": "CT",
      },
      JSON.stringify(makeRec("rec_ct_1", "0x" + "4".repeat(64))),
      "127.0.0.1"
    );
    assert.equal(r4.status, 201);

    const anRes = await srv.handleRequest(
      "GET",
      `/api/v1/deployments/${depId}/analytics`,
      { "x-ftdp-api-key": "test-api-key-state-map" },
      "",
      "127.0.0.1"
    );
    assert.equal(anRes.status, 200);
    const analytics = JSON.parse(anRes.body) as {
      byRegion: Array<{ code: string; events: number }>;
      bySubregion: Array<{ code: string; label: string; kind: string; events: number }>;
    };
    const us = analytics.byRegion.find((r) => r.code === "US");
    assert.equal(us?.events, 4);
    assert.ok(analytics.bySubregion.some((s) => s.code === "US-TX" && s.label === "Texas" && s.kind === "state"));
    assert.ok(analytics.bySubregion.some((s) => s.code === "US-FL" && s.label === "Florida" && s.kind === "state"));
    assert.ok(analytics.bySubregion.some((s) => s.code === "US-CT" && s.label === "Connecticut" && s.kind === "state"));
    assert.ok(analytics.bySubregion.some((s) => s.code === "US-ET" && s.kind === "timezone"));
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
