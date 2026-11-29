import test from "node:test";
import assert from "node:assert/strict";
import { createFtdpServer } from "../server";
import { FtdpStore } from "../store";

test("Dynamic CORS allows static origins and HTTPS DNS-verified third-party domains while blocking unverified origins", async () => {
  const store = new FtdpStore();
  const depId = "0x" + "ab".repeat(32);
  store.state.deployments[depId] = {
    id: depId,
    organizationId: "org-pixelguild",
    name: "PixelGuild.gg",
    adminAddress: "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui",
    flags: [],
    createdAt: Math.floor(Date.now() / 1000),
  };
  store.state.domains = {
    [depId]: [
      {
        domain: "pixelguild.gg",
        deploymentId: depId,
        txtHost: "_ftdp-verify.pixelguild.gg",
        txtValue: "ftdp-verify=verified123",
        verified: true,
        verifiedAt: Math.floor(Date.now() / 1000),
        createdAt: Math.floor(Date.now() / 1000),
      },
      {
        domain: "pending-site.org",
        deploymentId: depId,
        txtHost: "_ftdp-verify.pending-site.org",
        txtValue: "ftdp-verify=pending456",
        verified: false,
        createdAt: Math.floor(Date.now() / 1000),
      },
    ],
  };

  const server = createFtdpServer({
    store,
    corsOrigin: "https://fairtradedata.xyz,https://fairtradedata.org",
  });

  // 1. Static allowlisted origin -> allowed
  const r1 = await server.fetchImpl("http://ftdp.local/health", {
    headers: { Origin: "https://fairtradedata.xyz" },
  });
  assert.equal(r1.headers.get("access-control-allow-origin"), "https://fairtradedata.xyz");
  assert.equal(r1.headers.get("vary"), "Origin");

  // 2. DNS-verified third-party apex & subdomain (HTTPS) -> dynamically allowed on OPTIONS & GET
  const r2 = await server.fetchImpl("http://ftdp.local/v1/records", {
    method: "OPTIONS",
    headers: { Origin: "https://pixelguild.gg" },
  });
  assert.equal(r2.status, 204);
  assert.equal(r2.headers.get("access-control-allow-origin"), "https://pixelguild.gg");

  const r3 = await server.fetchImpl("http://ftdp.local/health", {
    headers: { Origin: "https://app.pixelguild.gg" },
  });
  assert.equal(r3.headers.get("access-control-allow-origin"), "https://app.pixelguild.gg");

  // 3. Plain HTTP for verified third-party non-localhost domain -> rejected (must be HTTPS)
  const r4 = await server.fetchImpl("http://ftdp.local/health", {
    headers: { Origin: "http://pixelguild.gg" },
  });
  assert.equal(r4.headers.get("access-control-allow-origin"), "https://fairtradedata.xyz");

  // 4. Unverified or unrelated domain -> blocked (never echoed)
  const r5 = await server.fetchImpl("http://ftdp.local/health", {
    headers: { Origin: "https://pending-site.org" },
  });
  assert.equal(r5.headers.get("access-control-allow-origin"), "https://fairtradedata.xyz");

  const r6 = await server.fetchImpl("http://ftdp.local/health", {
    headers: { Origin: "https://evil-pixelguild.gg" },
  });
  assert.equal(r6.headers.get("access-control-allow-origin"), "https://fairtradedata.xyz");
});
