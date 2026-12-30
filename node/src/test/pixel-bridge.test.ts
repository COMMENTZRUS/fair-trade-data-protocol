import assert from "node:assert/strict";
import test from "node:test";
import { createFtdpServer } from "../server";
import { FtdpStore } from "../store";
import { signJwt } from "../auth";
import { encodeBase58 } from "@ftdp/sdk";
import { ensureAgenticState } from "../agentic/agenticStore";

test("Private Union Pixel IDs: validates formats, gates raw IDs behind member ACL & outputs consent snippet", async () => {
  const store = new FtdpStore();
  const jwtSecret = "pixel-bridge-jwt-secret";
  const srv = createFtdpServer({
    store,
    apiKey: "pixel-op-key",
    jwtSecret,
  });
  const nowSec = Math.floor(Date.now() / 1000);
  const ownerWallet = encodeBase58(Buffer.alloc(32, 0x01));
  const memberWallet = encodeBase58(Buffer.alloc(32, 0x02));
  const buyerWallet = encodeBase58(Buffer.alloc(32, 0x03));
  const ownerJwt = signJwt({ chain: "solana", publicKey: ownerWallet, exp: nowSec + 3600 }, jwtSecret);
  const memberJwt = signJwt({ chain: "solana", publicKey: memberWallet, exp: nowSec + 3600 }, jwtSecret);
  const buyerJwt = signJwt({ chain: "solana", publicKey: buyerWallet, exp: nowSec + 3600 }, jwtSecret);

  const call = (method: string, path: string, headers: Record<string, string> = {}, body?: unknown) =>
    srv.handleRequest(
      method,
      path,
      { host: "api.fairtradedata.org", ...(body ? { "content-type": "application/json" } : {}), ...headers },
      body ? JSON.stringify(body) : "",
      "198.51.100.55"
    );

  // Create Private Union
  const created = await call(
    "POST",
    "/v1/private-unions",
    { authorization: `Bearer ${ownerJwt}` },
    { name: "Co-op Retail Media", description: "Invite-only retail co-op", pricePerQueryUsdc: 5 }
  );
  assert.equal(created.status, 201);
  const unionId = JSON.parse(created.body).data.id as string;

  // Approve memberWallet as member and buyerWallet as buyer-only
  await call(
    "POST",
    `/v1/private-unions/${unionId}/allowlist`,
    { authorization: `Bearer ${ownerJwt}` },
    { addMember: memberWallet, addBuyer: buyerWallet }
  );

  // Reject invalid / XSS pixel IDs & PII in labels
  assert.equal(
    (
      await call(
        "POST",
        `/v1/private-unions/${unionId}/pixels`,
        { authorization: `Bearer ${ownerJwt}` },
        { network: "meta", pixelId: "<script>alert(1)</script>" }
      )
    ).status,
    400
  );
  assert.equal(
    (
      await call(
        "POST",
        `/v1/private-unions/${unionId}/pixels`,
        { authorization: `Bearer ${ownerJwt}` },
        { network: "meta", pixelId: "123456789012345", label: "alice@example.com" }
      )
    ).status,
    400
  );
  // Reject XSS script breakout characters in pixel label
  assert.equal(
    (
      await call(
        "POST",
        `/v1/private-unions/${unionId}/pixels`,
        { authorization: `Bearer ${ownerJwt}` },
        { network: "meta", pixelId: "123456789012345", label: "</script><script>alert(1)</script>" }
      )
    ).status,
    400
  );

  // Non-owner cannot add pixel IDs
  assert.equal(
    (
      await call(
        "POST",
        `/v1/private-unions/${unionId}/pixels`,
        { authorization: `Bearer ${memberJwt}` },
        { network: "meta", pixelId: "123456789012345" }
      )
    ).status,
    403
  );

  // Owner adds Meta + Google Ads pixels
  const metaAdd = await call(
    "POST",
    `/v1/private-unions/${unionId}/pixels`,
    { authorization: `Bearer ${ownerJwt}` },
    { network: "meta", pixelId: "123456789012345", label: "Brand Meta Pixel", consentGateBit: 8 }
  );
  assert.equal(metaAdd.status, 201);
  const metaEntryId = JSON.parse(metaAdd.body).data.pixel.id as string;
  assert.match(JSON.parse(metaAdd.body).data.consentSnippet, /FTDP\.onConsent/);

  const adsAdd = await call(
    "POST",
    `/v1/private-unions/${unionId}/pixels`,
    { authorization: `Bearer ${ownerJwt}` },
    { network: "google_ads", pixelId: "AW-987654321" }
  );
  assert.equal(adsAdd.status, 201);

  // Duplicate rejected with 409
  assert.equal(
    (
      await call(
        "POST",
        `/v1/private-unions/${unionId}/pixels`,
        { authorization: `Bearer ${ownerJwt}` },
        { network: "meta", pixelId: "123456789012345" }
      )
    ).status,
    409
  );

  // Approved member CAN read full pixel IDs + snippet
  const memberGet = await call(
    "GET",
    `/v1/private-unions/${unionId}/pixels`,
    { authorization: `Bearer ${memberJwt}` }
  );
  assert.equal(memberGet.status, 200);
  const memberData = JSON.parse(memberGet.body).data;
  assert.equal(memberData.pixels.length, 2);
  assert.equal(memberData.pixels[0].pixelId, "123456789012345");

  // Buyer-only CANNOT view raw pixel IDs (403 on /pixels, summary shows only pixelCount & pixelNetworks)
  assert.equal(
    (
      await call(
        "GET",
        `/v1/private-unions/${unionId}/pixels`,
        { authorization: `Bearer ${buyerJwt}` }
      )
    ).status,
    403
  );
  const buyerDetail = await call(
    "GET",
    `/v1/private-unions/${unionId}`,
    { authorization: `Bearer ${buyerJwt}` }
  );
  assert.equal(buyerDetail.status, 200);
  const buyerView = JSON.parse(buyerDetail.body).data;
  assert.equal(buyerView.pixelCount, 2);
  assert.deepEqual(buyerView.pixelNetworks, ["meta", "google_ads"]);
  assert.equal(buyerView.pixelConfigs, undefined);

  // Owner removes Meta pixel cleanly
  const delRes = await call(
    "DELETE",
    `/v1/private-unions/${unionId}/pixels/${metaEntryId}`,
    { authorization: `Bearer ${ownerJwt}` }
  );
  assert.equal(delRes.status, 200);
  assert.equal(JSON.parse(delRes.body).data.pixels.length, 1);
});

test("Public Union PII-Decoupled Pixel Import: shreds PII & tracker IDs, supports CSV, fails closed on embedded PII", async () => {
  const store = new FtdpStore();
  const jwtSecret = "pixel-import-jwt-secret";
  const srv = createFtdpServer({
    store,
    apiKey: "pixel-import-op-key",
    jwtSecret,
  });
  const nowSec = Math.floor(Date.now() / 1000);
  const userWallet = encodeBase58(Buffer.alloc(32, 0x09));
  const userJwt = signJwt({ chain: "solana", publicKey: userWallet, exp: nowSec + 3600 }, jwtSecret);
  const call = (method: string, path: string, headers: Record<string, string> = {}, body?: unknown) =>
    srv.handleRequest(
      method,
      path,
      { host: "api.fairtradedata.org", ...(body ? { "content-type": "application/json" } : {}), ...headers },
      body ? JSON.stringify(body) : "",
      "198.51.100.88"
    );

  // 1. Requires auth and consentAttested: true
  assert.equal(
    (await call("POST", "/v1/unions/du_ecommerce_shopping_intent/pixel-import", {}, { consentAttested: true, rows: [] })).status,
    401
  );
  assert.equal(
    (
      await call(
        "POST",
        "/v1/unions/du_ecommerce_shopping_intent/pixel-import",
        { authorization: `Bearer ${userJwt}` },
        { network: "meta", consentAttested: false, rows: [{ event: "AddToCart", topic: "streetwear" }] }
      )
    ).status,
    400
  );

  // 2. JSON import strips emails, phones, IPs, fbclid, _fbp, _fbc, gclid & rejects row with embedded email inside topic
  const jsonImport = await call(
    "POST",
    "/v1/unions/du_ecommerce_shopping_intent/pixel-import",
    { authorization: `Bearer ${userJwt}` },
    {
      network: "meta",
      consentAttested: true,
      rows: [
        {
          event: "AddToCart",
          topic: "streetwear",
          email: "buyer@secret.example",
          phone: "+14155550199",
          ip_address: "203.0.113.9",
          fbp: "fb.1.123456.7890",
          fbclid: "IwAR123abc",
          gclid: "EAIaIQobChMI",
          external_id: "cust_42",
          device: "mobile",
          region: "US-CA",
          source: "instagram",
          count: 3,
        },
        {
          event: "Purchase",
          topic: "poisoned buyer@secret.example topic",
        },
      ],
    }
  );
  assert.equal(jsonImport.status, 201);
  const res = JSON.parse(jsonImport.body);
  assert.equal(res.decoupled, true);
  assert.equal(res.piiFields, 0);
  assert.equal(res.importedCount, 1);
  assert.equal(res.rejectedPiiRows, 1);
  assert.ok(res.piiFieldsShredded.includes("email"));
  assert.ok(res.piiFieldsShredded.includes("phone"));
  assert.ok(res.piiFieldsShredded.includes("ip_address"));
  assert.ok(res.piiFieldsShredded.includes("external_id"));
  assert.ok(res.trackerIdsStripped.includes("fbp"));
  assert.ok(res.trackerIdsStripped.includes("fbclid"));
  assert.ok(res.trackerIdsStripped.includes("gclid"));
  assert.match(res.receiptHash, /^0x[0-9a-f]{64}$/);

  // Confirm ZERO raw PII strings exist in stored union signals, and publisherId is bound to authenticated user
  const agState = ensureAgenticState(store);
  const storedRaw = JSON.stringify(agState.signals.du_ecommerce_shopping_intent || []);
  assert.ok(!storedRaw.includes("buyer@secret.example"));
  assert.ok(!storedRaw.includes("4155550199"));
  assert.ok(!storedRaw.includes("203.0.113.9"));
  assert.ok(!storedRaw.includes("IwAR123abc"));
  assert.ok(!storedRaw.includes("cust_42"));
  assert.equal(agState.signals.du_ecommerce_shopping_intent?.[0]?.publisherId, userWallet);

  // 3. CSV import works cleanly too
  const csvImport = await call(
    "POST",
    "/v1/unions/du_ecommerce_shopping_intent/pixel-import",
    { authorization: `Bearer ${userJwt}` },
    {
      network: "google_ads",
      consentAttested: true,
      csvText: "event,topic,email,gclid,device,region\nViewContent,apparel,test@example.com,gclid_xyz,desktop,US\nPurchase,ebooks,other@example.com,gclid_999,mobile,CA",
    }
  );
  assert.equal(csvImport.status, 201);
  assert.equal(JSON.parse(csvImport.body).importedCount, 2);

  // 4. Rejects batch when ALL rows contain embedded PII in retained text
  const allBad = await call(
    "POST",
    "/v1/unions/du_ecommerce_shopping_intent/pixel-import",
    { authorization: `Bearer ${userJwt}` },
    {
      network: "x",
      consentAttested: true,
      rows: [{ event: "Lead", topic: "contact me at leaky@example.com" }],
    }
  );
  assert.equal(allBad.status, 400);
  assert.match(JSON.parse(allBad.body).error, /pii_forbidden/i);
});
