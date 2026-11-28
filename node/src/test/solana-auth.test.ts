import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { FtdpStore } from "../store";
import { createFtdpServer } from "../server";
import { encodeBase58 } from "../solanaAuth";

test("Solana Ed25519 wallet auth verifies Phantom-compatible signMessage, blocks replay, and enforces multi-origin CORS", async () => {
  const store = new FtdpStore();
  const { fetchImpl } = createFtdpServer({
    store,
    corsOrigin: "https://fairtradedata.xyz,https://fairtradedata.org",
  });

  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const rawPub = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const solPubkey = encodeBase58(rawPub);
  const base = "http://ftdp.local";

  // 1. Multi-origin CORS allowlist echoes matching Origin and includes Vary: Origin
  const corsRes = await fetchImpl(`${base}/health`, {
    headers: { Origin: "https://fairtradedata.xyz" },
  });
  assert.equal(corsRes.status, 200);
  assert.equal(corsRes.headers.get("access-control-allow-origin"), "https://fairtradedata.xyz");
  assert.equal(corsRes.headers.get("vary"), "Origin");

  const corsOther = await fetchImpl(`${base}/health`, {
    headers: { Origin: "https://evil.example" },
  });
  assert.notEqual(corsOther.headers.get("access-control-allow-origin"), "https://evil.example");

  // 2. Request Solana sign-in nonce
  const nonceRes = await fetchImpl(`${base}/api/v1/auth/solana/nonce`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ publicKey: solPubkey }),
  });
  assert.equal(nonceRes.status, 200);
  const { nonce } = (await nonceRes.json()) as { nonce: string };
  assert.ok(nonce.includes(solPubkey));

  // 3. Forged signature must be rejected (401)
  const badRes = await fetchImpl(`${base}/api/v1/auth/solana/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ publicKey: solPubkey, signature: Buffer.alloc(64, 7).toString("base64") }),
  });
  assert.equal(badRes.status, 401);

  // 4. Valid Ed25519 signature succeeds (200) and issues JWT
  const sig = crypto.sign(null, Buffer.from(nonce, "utf8"), privateKey);
  const okRes = await fetchImpl(`${base}/api/v1/auth/solana/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ publicKey: solPubkey, signature: sig.toString("base64") }),
  });
  assert.equal(okRes.status, 200);
  const authBody = (await okRes.json()) as { token: string; publicKey: string; chain: string };
  assert.equal(authBody.publicKey, solPubkey);
  assert.equal(authBody.chain, "solana");
  assert.equal(authBody.token.split(".").length, 3);

  // 5. Nonce replay must fail (401)
  const replayRes = await fetchImpl(`${base}/api/v1/auth/solana/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ publicKey: solPubkey, signature: sig.toString("base64") }),
  });
  assert.equal(replayRes.status, 401);
});
