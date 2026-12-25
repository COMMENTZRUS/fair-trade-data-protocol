import test from "node:test";
import assert from "node:assert/strict";
import { parseServerLogsToZeroPiiRows } from "../src/parser.mjs";

test("@ftdp/import parses Nginx, Cloudflare JSONL, and Vercel JSONL while shredding IPs, emails, query strings, bots, and static assets", () => {
  const deploymentId = "0x" + "ab".repeat(32);

  // 1. Nginx combined log with raw IP, query email leak, static asset, and Googlebot
  const nginxLog = [
    `203.0.113.42 - - [19/Dec/2026:08:15:42 +0000] "GET /clean-energy/solar-grid?email=alice@example.com HTTP/2.0" 200 4120 "https://www.google.com/search?q=solar" "Mozilla/5.0 (Macintosh; Intel Mac OS X)"`,
    `203.0.113.42 - - [19/Dec/2026:08:15:43 +0000] "GET /assets/app.bundle.js HTTP/2.0" 200 18000 "-" "Mozilla/5.0"`,
    `198.51.100.99 - - [19/Dec/2026:08:16:00 +0000] "GET /technology/ai-chips HTTP/2.0" 200 3200 "-" "Googlebot/2.1"`,
  ].join("\n");

  const nginxRes = parseServerLogsToZeroPiiRows(nginxLog, { deploymentId, format: "nginx" });
  assert.equal(nginxRes.rows.length, 1);
  assert.equal(nginxRes.stats.skippedStaticOrBot, 2);
  assert.equal(nginxRes.stats.queryStringsStripped, 1);
  assert.equal(nginxRes.stats.rawPiiTransmittedBytes, 0);
  assert.equal(nginxRes.rows[0].topic, "clean-energy");
  assert.equal(nginxRes.rows[0].path, "/clean-energy/solar-grid");
  assert.equal(nginxRes.rows[0].trafficChannel, "search");
  assert.equal(nginxRes.rows[0].deviceClass, "desktop");
  assert.equal(nginxRes.rows[0].piiFields, 0);
  const nginxSerialized = JSON.stringify(nginxRes.rows);
  assert.ok(!nginxSerialized.includes("203.0.113.42"), "Raw IP must never appear");
  assert.ok(!nginxSerialized.includes("alice@example.com"), "Raw email must never appear");

  // 2. Cloudflare Logpush JSONL
  const cfLog = JSON.stringify({
    ClientIP: "198.51.100.77",
    ClientRequestMethod: "GET",
    ClientRequestURI: "/running-shoes/marathon-2026?token=secret123",
    EdgeResponseStatus: 200,
    ClientRequestReferer: "https://newsletter.substack.com/",
    ClientRequestUserAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile",
    ClientCountry: "gb",
    EdgeStartTimestamp: 1797670000000000000,
  });
  const cfRes = parseServerLogsToZeroPiiRows(cfLog, { deploymentId, format: "cloudflare" });
  assert.equal(cfRes.rows.length, 1);
  assert.equal(cfRes.rows[0].topic, "running-shoes");
  assert.equal(cfRes.rows[0].trafficChannel, "newsletter");
  assert.equal(cfRes.rows[0].deviceClass, "mobile");
  assert.equal(cfRes.rows[0].region, "GB");
  assert.ok(!JSON.stringify(cfRes.rows).includes("198.51.100.77"));

  // 3. Vercel JSONL Log Drain
  const vercelLog = JSON.stringify({
    proxy: {
      clientIp: "192.0.2.55",
      method: "GET",
      path: "/macro-finance/usdc-rails?user=bob@test.com",
      statusCode: 200,
      referer: "https://x.com/",
      userAgent: ["Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) Tablet"],
      region: "us",
      timestamp: 1797670100000,
    },
  });
  const vcRes = parseServerLogsToZeroPiiRows(vercelLog, { deploymentId, format: "vercel" });
  assert.equal(vcRes.rows.length, 1);
  assert.equal(vcRes.rows[0].topic, "macro-finance");
  assert.equal(vcRes.rows[0].trafficChannel, "social");
  assert.equal(vcRes.rows[0].deviceClass, "tablet");
  assert.equal(vcRes.rows[0].region, "US");
  assert.ok(!JSON.stringify(vcRes.rows).includes("192.0.2.55"));
  assert.ok(!JSON.stringify(vcRes.rows).includes("bob@test.com"));

  // 4. M8: secret HMAC key produces different hash than public deploymentId SHA-256, and sensitive path segments are redacted
  const logWithSecrets = [
    `203.0.113.42 - - [19/Dec/2026:08:15:42 +0000] "GET /reset-password/superSecretResetToken12345/550e8400-e29b-41d4-a716-446655440000/deadbeefcafebabe12345678/sk-proj-1234567890abcdef HTTP/2.0" 200 100 "-" "Mozilla/5.0"`,
  ].join("\n");
  const noSalt = parseServerLogsToZeroPiiRows(logWithSecrets, { deploymentId, format: "nginx", quiet: true });
  const withSalt = parseServerLogsToZeroPiiRows(logWithSecrets, {
    deploymentId,
    format: "nginx",
    hmacKey: "top-secret-hmac-salt-value",
  });
  assert.equal(noSalt.stats.usedSecretHmac, false);
  assert.equal(withSalt.stats.usedSecretHmac, true);
  assert.notEqual(noSalt.rows[0].uidHash, withSalt.rows[0].uidHash);
  const cleanedPath = withSalt.rows[0].path;
  assert.ok(!cleanedPath.includes("superSecretResetToken12345"), "Reset token segment must be redacted");
  assert.ok(!cleanedPath.includes("550e8400-e29b-41d4-a716-446655440000"), "UUID segment must be redacted");
  assert.ok(!cleanedPath.includes("deadbeefcafebabe12345678"), "Long hex segment must be redacted");
  assert.ok(!cleanedPath.includes("sk-proj-"), "API key segment must be redacted");
});
