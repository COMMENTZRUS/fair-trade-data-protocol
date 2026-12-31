import test from "node:test";
import assert from "node:assert/strict";
import { FtdpStore } from "../store";
import { createFtdpServer } from "../server";

test("Zero-ID install & download metrics enforce strict allowlist, bot filter, P3A rollups, and rate limit", async () => {
  const store = new FtdpStore();
  const srv = createFtdpServer({ store, apiKey: "install-metrics-op", jwtSecret: "install-metrics-jwt" });
  const call = async (
    method: string,
    route: string,
    body?: unknown,
    headers: Record<string, string> = {},
    ip = "198.51.100.77"
  ) => {
    const res = await srv.handleRequest(
      method,
      route,
      {
        host: "ftdp.local",
        "content-type": "application/json",
        "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/134.0.0.0",
        ...headers,
      },
      body !== undefined ? JSON.stringify(body) : "",
      ip
    );
    return { status: res.status, json: () => JSON.parse(res.body) };
  };

  // 1. Rejects any user ID / nodeId / email / wallet / url
  for (const bad of ["nodeId", "userId", "email", "wallet", "url"]) {
    const r = await call("POST", "/v1/passport/install-ping", {
      event: "first_install",
      platform: "chrome",
      version: "3.14.0",
      [bad]: "secret-value",
    });
    assert.equal(r.status, 400, `Expected 400 for forbidden field ${bad}`);
    assert.equal(r.json().error, "unexpected_field");
  }

  // 2. Ignores known bot User-Agents silently (202)
  const botRes = await call(
    "POST",
    "/v1/passport/install-ping",
    { event: "first_install", isFirstToday: true, isFirst7d: true, isFirst30d: true, platform: "chrome", version: "3.14.0" },
    { "user-agent": "Googlebot/2.1 (+http://www.google.com/bot.html)" }
  );
  assert.equal(botRes.status, 202);
  assert.equal(botRes.json().ignored, "bot_user_agent");

  // 3. Valid first_install increments install + DAU + WAU + MAU + platform + version + cohort
  const ok1 = await call(
    "POST",
    "/v1/passport/install-ping",
    {
      event: "first_install",
      isFirstToday: true,
      isFirst7d: true,
      isFirst30d: true,
      platform: "firefox",
      version: "3.14.0",
      installCohort: "2026-W53",
    },
    {},
    "198.51.100.88"
  );
  assert.equal(ok1.status, 201);
  assert.equal(ok1.json().zeroUserIds, true);
  assert.equal(ok1.json().zeroIpStored, true);

  // 4. Subsequent active_ping on next day increments ONLY DAU (not install/WAU/MAU)
  const ok2 = await call(
    "POST",
    "/v1/passport/install-ping",
    {
      event: "active_ping",
      isFirstToday: true,
      isFirst7d: false,
      isFirst30d: false,
      platform: "chrome",
      version: "3.14.0",
      installCohort: "2026-W53",
    },
    {},
    "198.51.100.88"
  );
  assert.equal(ok2.status, 201);

  // 5. Portal download click tracking
  const badChan = await call("POST", "/v1/metrics/install-intent", { channel: "evil" });
  assert.equal(badChan.status, 400);
  const c1 = await call("POST", "/v1/metrics/install-intent", { channel: "chrome-store", version: "3.14.0" });
  assert.equal(c1.status, 201);
  const c2 = await call("POST", "/v1/metrics/install-intent", { channel: "zip-firefox", version: "3.14.0" });
  assert.equal(c2.status, 201);

  // 6. Summary matches exact counts with zero PII/IDs
  const summaryRes = await call("GET", "/v1/passport/install-metrics");
  assert.equal(summaryRes.status, 200);
  const s = summaryRes.json();
  assert.equal(s.totalFirstInstalls, 1);
  assert.equal(s.activeHumans24h, 2);
  assert.equal(s.activeHumans7d, 1);
  assert.equal(s.activeHumans30d, 1);
  assert.equal(s.byPlatform.firefox, 1);
  assert.equal(s.byPlatform.chrome, 1);
  assert.equal(s.byVersion["3.14.0"], 2);
  assert.equal(s.downloadClicks.total, 2);
  assert.equal(s.downloadClicks.byChannel["chrome-store"], 1);
  assert.equal(s.downloadClicks.byChannel["zip-firefox"], 1);
  assert.equal(s.privacyGuarantees.zeroUserIds, true);
  assert.equal(s.privacyGuarantees.zeroIpStored, true);

  // 7. Rate limit trips after 6 pings/min from same IP
  let saw429 = false;
  for (let i = 0; i < 6; i += 1) {
    const r = await call(
      "POST",
      "/v1/passport/install-ping",
      {
        event: "active_ping",
        isFirstToday: false,
        isFirst7d: false,
        isFirst30d: false,
        platform: "chrome",
        version: "3.14.0",
      },
      {},
      "198.51.100.88"
    );
    if (r.status === 429) saw429 = true;
  }
  assert.equal(saw429, true);
});
