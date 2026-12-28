import test from "node:test";
import assert from "node:assert/strict";
import { parseServerLogsToZeroPiiRows, parseServerLogStreamToZeroPiiRows } from "../src/parser.mjs";

test("@ftdp/import parses Nginx, Cloudflare JSONL, and Vercel JSONL while shredding IPs, emails, query strings, bots, and static assets", () => {
  const deploymentId = "0x" + "ab".repeat(32);
  const hmacKey = "top-secret-hmac-salt-value";

  // 1. Nginx combined log with raw IP, query email leak, static asset, and Googlebot
  const nginxLog = [
    `203.0.113.42 - - [19/Dec/2026:08:15:42 +0000] "GET /clean-energy/solar-grid?email=alice@example.com HTTP/2.0" 200 4120 "https://www.google.com/search?q=solar" "Mozilla/5.0 (Macintosh; Intel Mac OS X)"`,
    `203.0.113.42 - - [19/Dec/2026:08:15:43 +0000] "GET /assets/app.bundle.js HTTP/2.0" 200 18000 "-" "Mozilla/5.0"`,
    `198.51.100.99 - - [19/Dec/2026:08:16:00 +0000] "GET /technology/ai-chips HTTP/2.0" 200 3200 "-" "Googlebot/2.1"`,
  ].join("\n");

  const nginxRes = parseServerLogsToZeroPiiRows(nginxLog, { deploymentId, format: "nginx", hmacKey });
  assert.equal(nginxRes.rows.length, 1);
  assert.equal(nginxRes.stats.skippedStaticOrBot, 2);
  assert.equal(nginxRes.stats.queryStringsStripped, 1);
  assert.equal(nginxRes.stats.rawPiiTransmittedBytes, 0);
  assert.equal(nginxRes.stats.usedSecretHmac, true);
  assert.equal(nginxRes.stats.truncated, false);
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
  const cfRes = parseServerLogsToZeroPiiRows(cfLog, { deploymentId, format: "cloudflare", hmacKey });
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
  const vcRes = parseServerLogsToZeroPiiRows(vercelLog, { deploymentId, format: "vercel", hmacKey });
  assert.equal(vcRes.rows.length, 1);
  assert.equal(vcRes.rows[0].topic, "macro-finance");
  assert.equal(vcRes.rows[0].trafficChannel, "social");
  assert.equal(vcRes.rows[0].deviceClass, "tablet");
  assert.equal(vcRes.rows[0].region, "US");
  assert.ok(!JSON.stringify(vcRes.rows).includes("192.0.2.55"));
  assert.ok(!JSON.stringify(vcRes.rows).includes("bob@test.com"));

  // 4. Fail-closed without salt unless allowUnsalted: true; salted HMAC differs from unsalted SHA-256
  const logWithSecrets = [
    `203.0.113.42 - - [19/Dec/2026:08:15:42 +0000] "GET /reset-password/superSecretResetToken12345/550e8400-e29b-41d4-a716-446655440000/deadbeefcafebabe12345678/sk-proj-1234567890abcdef HTTP/2.0" 200 100 "-" "Mozilla/5.0"`,
  ].join("\n");
  assert.throws(
    () => parseServerLogsToZeroPiiRows(logWithSecrets, { deploymentId, format: "nginx", hmacKey: "" }),
    /FTDP_IMPORT_SALT/
  );
  const noSalt = parseServerLogsToZeroPiiRows(logWithSecrets, {
    deploymentId,
    format: "nginx",
    hmacKey: "",
    allowUnsalted: true,
    quiet: true,
  });
  const withSalt = parseServerLogsToZeroPiiRows(logWithSecrets, {
    deploymentId,
    format: "nginx",
    hmacKey,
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

test("@ftdp/import stream parser handles double-encoding, malformed %, matrix params, compressed IPv6, new secrets/segments, and maxRows truncation", async () => {
  const deploymentId = "0x" + "cd".repeat(32);
  const hmacKey = "stream-test-hmac-salt";

  async function* genLines() {
    yield `203.0.113.10 - - [19/Dec/2026:08:20:00 +0000] "GET /100%-off/user%2540example.com;jsessionid=ABC987654/2001:db8::1/::ffff:192.0.2.1/ftdp_agt_secret123456/ftdp_ctx_token123456/sk_live_abcdefghijkl1234/rk_live_abcdefghijkl1234/pk_live_abcdefghijkl1234 HTTP/2.0" 200 256 "-" "Mozilla/5.0"`;
    yield `203.0.113.11 - - [19/Dec/2026:08:20:01 +0000] "GET /auth/myAuthCode/session/mySessId/secret/mySecretVal/key/myApiKey/code/oauthCode123/oauth/callbackVal HTTP/2.0" 200 256 "-" "Mozilla/5.0"`;
    yield `203.0.113.12 - - [19/Dec/2026:08:20:02 +0000] "GET /energy/wind-turbines HTTP/2.0" 200 256 "-" "Mozilla/5.0"`;
  }

  // Fail closed on stream without salt
  await assert.rejects(
    () => parseServerLogStreamToZeroPiiRows(genLines(), { deploymentId, hmacKey: "" }),
    /FTDP_IMPORT_SALT/
  );

  // Truncates at maxRows = 2 and sets truncated: true
  const res = await parseServerLogStreamToZeroPiiRows(genLines(), {
    deploymentId,
    format: "nginx",
    hmacKey,
    maxRows: 2,
    quiet: true,
  });
  assert.equal(res.rows.length, 2);
  assert.equal(res.stats.truncated, true);
  assert.equal(res.stats.maxRows, 2);

  const p0 = res.rows[0].path;
  assert.ok(!p0.includes("example.com"), `Double-encoded email leaked: ${p0}`);
  assert.ok(!p0.includes("jsessionid"), `Matrix param leaked: ${p0}`);
  assert.ok(!p0.includes("2001:db8::1"), `Compressed IPv6 leaked: ${p0}`);
  assert.ok(!p0.includes("192.0.2.1"), `IPv4-mapped IPv6 leaked: ${p0}`);
  for (const leak of ["ftdp_agt_", "ftdp_ctx_", "sk_live_", "rk_live_", "pk_live_"]) {
    assert.ok(!p0.includes(leak), `Secret prefix ${leak} leaked: ${p0}`);
  }

  const p1 = res.rows[1].path;
  for (const segVal of ["myAuthCode", "mySessId", "mySecretVal", "myApiKey", "oauthCode123", "callbackVal"]) {
    assert.ok(!p1.includes(segVal), `Sensitive segment ${segVal} leaked: ${p1}`);
  }
});
