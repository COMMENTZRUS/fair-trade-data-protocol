import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { createFtdpServer } from "../server";
import { FtdpStore } from "../store";
import { signJwt } from "../auth";
import { ensureAgenticState } from "../agentic/agenticStore";
import { ingestForceRevoke } from "../agentic/forceRevoke";
import { DefraClient } from "../defraClient";
import { PiiEnvelopeCrypto } from "../piiCrypto";

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function base58Encode(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  let x = BigInt("0x" + Buffer.from(bytes).toString("hex"));
  const base = 58n;
  let out = "";
  while (x > 0n) {
    const mod = x % base;
    x = x / base;
    out = BASE58_ALPHABET[Number(mod)] + out;
  }
  for (let i = 0; i < bytes.length && bytes[i] === 0; i++) {
    out = "1" + out;
  }
  return out;
}

function makeSolanaEd25519Keypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const spki = publicKey.export({ type: "spki", format: "der" }) as Buffer;
  const rawPub = spki.subarray(spki.length - 32);
  return {
    pubkeyBase58: base58Encode(rawPub),
    signMessageBase58: (message: string) => {
      const sig = crypto.sign(null, Buffer.from(message, "utf8"), privateKey);
      return base58Encode(sig);
    },
  };
}

function createMockDefraClient() {
  const calls: Array<{ op: string; args: unknown }> = [];
  const mock = {
    addDocumentRelation: async (args: unknown) => {
      calls.push({ op: "add", args });
      return { ok: true };
    },
    deleteDocumentRelation: async (args: unknown) => {
      calls.push({ op: "delete", args });
      return { ok: true };
    },
  } as unknown as DefraClient;
  return { mock, calls };
}

test("BYOC Context Grants: ACP sync, scope isolation, expiry, maxReads, UI revoke, Solana kill switch & MCP tool", async () => {
  const store = new FtdpStore();
  ensureAgenticState(store);
  const { mock: defraClient, calls: defraCalls } = createMockDefraClient();
  const jwtSecret = "byoc-test-jwt-secret-12345678901234567890";
  const apiKey = "byoc-admin-api-key";
  let nowSec = 1_750_000_000;

  const srv = createFtdpServer({
    store,
    apiKey,
    jwtSecret,
    piiCrypto: new PiiEnvelopeCrypto("byoc-test-pii-master-key-32-bytes-min!"),
    defraClient,
    nowSec: () => nowSec,
  });

  const userJwt = signJwt(
    { sub: "user:alice@example.org", wallet: "0x1111111111111111111111111111111111111111", exp: nowSec + 86_400 },
    jwtSecret
  );

  // Seed 2 encrypted Living History sessions for Alice
  const seedRes1 = await srv.fetchImpl("http://ftdp.local/v1/living-history/sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${userJwt}` },
    body: JSON.stringify({
      startedAt: nowSec - 7200,
      endedAt: nowSec - 6400,
      topics: ["trail-running"],
      note: "Comparing rugged waterproof trail runners",
      entries: [
        {
          url: "https://runnersworld.example/reviews/best-trail-shoes",
          titleClean: "Best Trail Running Shoes 2026",
          topic: "trail-running",
          dwellSeconds: 420,
          visitedAt: nowSec - 7100,
        },
      ],
      source: "extension",
      lightNodeVerified: true,
    }),
  });
  assert.equal(seedRes1.status, 201);

  const seedRes2 = await srv.fetchImpl("http://ftdp.local/v1/living-history/sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${userJwt}` },
    body: JSON.stringify({
      startedAt: nowSec - 3600,
      endedAt: nowSec - 3200,
      topics: ["solar-panels"],
      note: "Checking rooftop solar payback times",
      entries: [
        {
          url: "https://solarguide.example/payback-calc",
          titleClean: "Rooftop Solar Payback Calculator",
          topic: "solar-panels",
          dwellSeconds: 300,
          visitedAt: nowSec - 3500,
        },
      ],
      source: "extension",
      lightNodeVerified: true,
    }),
  });
  assert.equal(seedRes2.status, 201);

  // 1. Create traits_only grant (maxReads = 2, allowedTopics = ["trail-running"])
  const grantRes = await srv.fetchImpl("http://ftdp.local/v1/living-history/context-grants", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${userJwt}` },
    body: JSON.stringify({
      appName: "Trail Shopping Bot",
      scope: "traits_only",
      allowedTopics: ["trail-running"],
      ttlHours: 24,
      maxReads: 2,
    }),
  });
  assert.equal(grantRes.status, 201);
  const grantJson = (await grantRes.json()) as {
    grant: { id: string; tokenPrefix: string; defraAcpStatus: string; appDid: string };
    contextToken: string;
    mcpConfig: string;
  };
  assert.match(grantJson.contextToken, /^ftdp_ctx_[a-f0-9]{48}$/);
  assert.equal(grantJson.grant.defraAcpStatus, "synced");
  assert.equal(defraCalls.length, 1);
  assert.equal(defraCalls[0].op, "add");
  assert.match(grantJson.mcpConfig, /ftdp_read_user_context/);

  // Plaintext token must NEVER be stored in agentic state
  const storedRaw = JSON.stringify(ensureAgenticState(store).contextGrants);
  assert.ok(!storedRaw.includes(grantJson.contextToken), "Plaintext ftdp_ctx_ token must never be persisted");

  // 2. Read traits_only: emits 0 URLs, hosts, titles, timestamps, and respects allowedTopics filter
  const readTraits = await srv.fetchImpl("http://ftdp.local/v1/living-history/context-grants/read", {
    headers: { "x-ftdp-context-token": grantJson.contextToken },
  });
  assert.equal(readTraits.status, 200);
  const traitsPayload = (await readTraits.json()) as Record<string, any>;
  assert.equal(traitsPayload.piiFields, 0);
  assert.equal(traitsPayload.readsRemaining, 1);
  const traitsText = JSON.stringify(traitsPayload);
  assert.ok(traitsText.includes("trail-running"));
  assert.ok(!traitsText.includes("solar-panels"), "allowedTopics must filter out solar-panels");
  assert.ok(!traitsText.includes("runnersworld.example"), "traits_only must strip URLs & hosts");
  assert.ok(!traitsText.includes("Best Trail Running Shoes"), "traits_only must strip page titles");

  // 3. Second read succeeds via MCP tool ftdp_read_user_context
  const agentKeyRes = await srv.fetchImpl("http://ftdp.local/v1/agents/keys", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-api-key": apiKey },
    body: JSON.stringify({ name: "ctx-agent", tenantId: "agent-ctx", scopes: ["read:catalog"] }),
  });
  assert.equal(agentKeyRes.status, 201);
  const agentKey = ((await agentKeyRes.json()) as { key?: string; apiKey?: string }).key!;

  const mcpRes = await srv.fetchImpl("http://ftdp.local/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": agentKey },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "ftdp_read_user_context",
        arguments: { contextToken: grantJson.contextToken, format: "markdown" },
      },
    }),
  });
  assert.equal(mcpRes.status, 200);
  const mcpJson = (await mcpRes.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
  assert.ok(!mcpJson.result.isError);
  assert.ok(mcpJson.result.content[0].text.includes("trail-running"));

  // 4. Third read hits maxReads -> 429
  const readLimit = await srv.fetchImpl("http://ftdp.local/v1/living-history/context-grants/read", {
    headers: { "x-ftdp-context-token": grantJson.contextToken },
  });
  assert.equal(readLimit.status, 429);
  assert.equal(((await readLimit.json()) as { error: string }).error, "context_grant_read_limit_reached");

  // 5. topic_summaries strips URLs & hosts; UI revoke calls deleteDocumentRelation & returns 403
  const sumRes = await srv.fetchImpl("http://ftdp.local/v1/living-history/context-grants", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${userJwt}` },
    body: JSON.stringify({ appName: "Summary Helper", scope: "topic_summaries", ttlHours: 24 }),
  });
  assert.equal(sumRes.status, 201);
  const sumJson = (await sumRes.json()) as { grant: { id: string }; contextToken: string };
  const readSum = await srv.fetchImpl("http://ftdp.local/v1/living-history/context-grants/read", {
    headers: { "x-ftdp-context-token": sumJson.contextToken },
  });
  assert.equal(readSum.status, 200);
  const sumText = JSON.stringify(await readSum.json());
  assert.ok(sumText.includes("summaries"));
  assert.ok(!sumText.includes("runnersworld.example"), "topic_summaries must strip URLs & hosts");

  const delRes = await srv.fetchImpl(`http://ftdp.local/v1/living-history/context-grants/${sumJson.grant.id}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${userJwt}` },
  });
  assert.equal(delRes.status, 200);
  assert.equal(defraCalls[defraCalls.length - 1].op, "delete");

  const readRevoked = await srv.fetchImpl("http://ftdp.local/v1/living-history/context-grants/read", {
    headers: { "x-ftdp-context-token": sumJson.contextToken },
  });
  assert.equal(readRevoked.status, 403);
  assert.equal(((await readRevoked.json()) as { error: string }).error, "context_grant_revoked");

  // MCP tool must also report error after revocation
  const mcpRevoked = await srv.fetchImpl("http://ftdp.local/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-agent-key": agentKey },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "ftdp_read_user_context", arguments: { contextToken: sumJson.contextToken } },
    }),
  });
  assert.equal(((await mcpRevoked.json()) as { result: { isError: boolean } }).result.isError, true);

  // 6. Expiry returns 401
  const expRes = await srv.fetchImpl("http://ftdp.local/v1/living-history/context-grants", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${userJwt}` },
    body: JSON.stringify({ appName: "Short Grant", scope: "full_clean_sessions", ttlHours: 1 }),
  });
  assert.equal(expRes.status, 201);
  const expJson = (await expRes.json()) as { grant: { id: string }; contextToken: string };
  const readClean = await srv.fetchImpl("http://ftdp.local/v1/living-history/context-grants/read", {
    headers: { "x-ftdp-context-token": expJson.contextToken },
  });
  assert.equal(readClean.status, 200);
  assert.ok(JSON.stringify(await readClean.json()).includes("runnersworld.example"));

  nowSec += 7200;
  const readExpired = await srv.fetchImpl("http://ftdp.local/v1/living-history/context-grants/read", {
    headers: { "x-ftdp-context-token": expJson.contextToken },
  });
  assert.equal(readExpired.status, 401);
  assert.equal(((await readExpired.json()) as { error: string }).error, "context_grant_expired");

  // 7. Solana SPL Memo v2 Force-Revoke Kill Switch -> 403 context_grant_revoked_on_solana
  const sol = makeSolanaEd25519Keypair();
  const ksGrantRes = await srv.fetchImpl("http://ftdp.local/v1/living-history/context-grants", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${userJwt}` },
    body: JSON.stringify({ appName: "Rogue AI Agent", scope: "traits_only", ttlHours: 48 }),
  });
  assert.equal(ksGrantRes.status, 201);
  const ksGrant = (await ksGrantRes.json()) as { grant: { id: string }; contextToken: string };

  const prepRes = await srv.fetchImpl(
    `http://ftdp.local/v1/living-history/context-grants/${ksGrant.grant.id}/kill-switch`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${userJwt}` },
      body: JSON.stringify({ solanaPubkey: sol.pubkeyBase58 }),
    }
  );
  assert.equal(prepRes.status, 200);
  const prep = (await prepRes.json()) as {
    memoTemplate: Record<string, unknown>;
    signingMessage: string;
    estimatedSignedBytes: number;
    maxBytes: number;
  };
  assert.ok(prep.estimatedSignedBytes <= prep.maxBytes);

  const signedMemo = {
    ...prep.memoTemplate,
    s: sol.signMessageBase58(prep.signingMessage),
  };
  const ingest = await ingestForceRevoke({
    store,
    memoPayload: signedMemo,
    source: "api",
    nowSec,
  });
  assert.equal(ingest.ok, true);

  const readKilled = await srv.fetchImpl("http://ftdp.local/v1/living-history/context-grants/read", {
    headers: { "x-ftdp-context-token": ksGrant.contextToken },
  });
  assert.equal(readKilled.status, 403);
  assert.equal(((await readKilled.json()) as { error: string }).error, "context_grant_revoked_on_solana");
});

test("BYOC ZK Trait Proofs: vault-backed & localSummary BLS12-381 Groth16 proofs, PII rejection & tamper detection", async () => {
  const store = new FtdpStore();
  ensureAgenticState(store);
  const jwtSecret = "byoc-zk-test-jwt-secret-123456789012345678";
  const nowSec = 1_750_100_000;

  const srv = createFtdpServer({
    store,
    apiKey: "byoc-zk-admin-key",
    jwtSecret,
    piiCrypto: new PiiEnvelopeCrypto("byoc-zk-pii-master-key-32-bytes-min!!"),
    nowSec: () => nowSec,
  });

  const userJwt = signJwt(
    { sub: "user:bob@example.org", wallet: "0x2222222222222222222222222222222222222222", exp: nowSec + 86_400 },
    jwtSecret
  );

  // Seed 3 trail-running sessions for Bob
  for (let i = 0; i < 3; i++) {
    const r = await srv.fetchImpl("http://ftdp.local/v1/living-history/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${userJwt}` },
      body: JSON.stringify({
        startedAt: nowSec - (i + 1) * 3600,
        endedAt: nowSec - (i + 1) * 3600 + 700,
        topics: ["trail-running"],
        entries: [
          {
            url: `https://trail.example/article-${i}`,
            titleClean: `Trail Article ${i}`,
            topic: "trail-running",
            dwellSeconds: 700,
            visitedAt: nowSec - (i + 1) * 3600,
          },
        ],
        source: "extension",
      }),
    });
    assert.equal(r.status, 201);
  }

  // 1. Vault-backed proof succeeds & verifies publicly
  const proveRes = await srv.fetchImpl("http://ftdp.local/v1/living-history/trait-proofs", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${userJwt}` },
    body: JSON.stringify({ topic: "trail-running", regionCohort: "US", ttlDays: 7 }),
  });
  assert.equal(proveRes.status, 201);
  const proved = (await proveRes.json()) as {
    proof: { proofId: string; proofByteLength: number; attestationSource: string; statement: { claimText: string } };
    verifyUrl: string;
  };
  assert.equal(proved.proof.proofByteLength, 196);
  assert.equal(proved.proof.attestationSource, "encrypted-vault");
  assert.match(proved.proof.statement.claimText, /Trail Running in US \(3-9 sessions\)/);

  const verRes = await srv.fetchImpl(
    `http://ftdp.local/v1/living-history/trait-proofs/${proved.proof.proofId}/verify`
  );
  assert.equal(verRes.status, 200);
  const ver = (await verRes.json()) as {
    valid: boolean;
    groth16Verified: boolean;
    claimMatched: boolean;
    piiFields: number;
  };
  assert.equal(ver.valid, true);
  assert.equal(ver.groth16Verified, true);
  assert.equal(ver.claimMatched, true);
  assert.equal(ver.piiFields, 0);

  // 2. Self-attested localSummary proof works without JWT
  const localRes = await srv.fetchImpl("http://ftdp.local/v1/living-history/trait-proofs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      localSummary: { topic: "clean-energy", sessionBucket: "1-2", dwellTier: "engaged", regionCohort: "US" },
    }),
  });
  assert.equal(localRes.status, 201);
  const localJson = (await localRes.json()) as { proof: { attestationSource: string } };
  assert.equal(localJson.proof.attestationSource, "local-device-self-attested");

  // 3. PII / extra fields in localSummary rejected with 400
  const piiRes = await srv.fetchImpl("http://ftdp.local/v1/living-history/trait-proofs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      localSummary: {
        topic: "clean-energy",
        sessionBucket: "1-2",
        dwellTier: "engaged",
        email: "bob@example.org",
      },
    }),
  });
  assert.equal(piiRes.status, 400);
  assert.match(((await piiRes.json()) as { error: string }).error, /pii_forbidden/);

  // 4. Tamper detection: mutating claimText fails claimMatched and valid
  ensureAgenticState(store).contextTraitProofs![proved.proof.proofId].statement.claimText = "Tampered claim";
  const tamperRes = await srv.fetchImpl(
    `http://ftdp.local/v1/living-history/trait-proofs/${proved.proof.proofId}/verify`
  );
  assert.equal(tamperRes.status, 200);
  const tamper = (await tamperRes.json()) as { valid: boolean; claimMatched: boolean };
  assert.equal(tamper.valid, false);
  assert.equal(tamper.claimMatched, false);
});
