import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  createLangGraphTools,
  createOpenAiAgentTools,
  createVercelAiTools,
  decodeX402Header,
  FtdpAgentClient,
  X402PaymentRequirements,
} from "../index";

test("@ftdp/agent-sdk decodes x402 headers, handles automatic 402->pay->retry, and exposes Vercel/OpenAI/LangGraph adapters", async () => {
  const sampleReq: X402PaymentRequirements = {
    scheme: "exact-solana-spl",
    network: "solana:mainnet-beta",
    mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    recipient: "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui",
    amountUsdc: 0.01,
    amountRaw: "10000",
    amountBaseUnits: "10000",
    nonce: "du_abcdef1234567890",
    memo: "ftdp:x402:du_abcdef1234567890",
    expiresAt: new Date(Date.now() + 900_000).toISOString(),
    revenueSplit: { publishersPct: 96.5, protocolPct: 3.5 },
  };
  const encoded = Buffer.from(JSON.stringify(sampleReq), "utf8").toString("base64");
  const decoded = decodeX402Header(encoded);
  assert.equal(decoded.nonce, sampleReq.nonce);
  assert.equal(decoded.memo, "ftdp:x402:du_abcdef1234567890");

  let callCount = 0;
  let paidMemo = "";
  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const hdrs = (init?.headers || {}) as Record<string, string>;
    if (url.endsWith("/v1/x402/unions")) {
      return new Response(JSON.stringify({ data: [{ id: "du_topnews_crypto_pulse", pricePerQueryUsdc: 0.01 }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("/v1/x402/unions/du_topnews_crypto_pulse/query")) {
      callCount += 1;
      if (!hdrs["X-Payment"]) {
        return new Response(JSON.stringify({ error: "payment_required", paymentRequirements: sampleReq }), {
          status: 402,
          headers: {
            "Content-Type": "application/json",
            "X-Payment-Requirements": encoded,
            "Access-Control-Expose-Headers": "X-Payment-Requirements",
          },
        });
      }
      return new Response(
        JSON.stringify({
          settled: true,
          unionId: "du_topnews_crypto_pulse",
          data: { piiFields: 0, totalConsentedSignals: 42 },
          receipt: { format: "FTDP_CONSENT_V1", receiptId: "rcpt_test1", piiFields: 0 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (url.endsWith("/mcp")) {
      const body = JSON.parse(String(init?.body || "{}")) as { id: number; params?: { name?: string } };
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: { structuredContent: { tool: body.params?.name, ok: true } },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (url.includes("/v1/receipts/")) {
      return new Response(JSON.stringify({ verified: true, receipt: { format: "FTDP_CONSENT_V1", piiFields: 0 } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("/v1/kya/")) {
      return new Response(JSON.stringify({ data: { actorId: "agent-1", score: 82, tier: "trusted", discountPct: 5 } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
  };

  const client = new FtdpAgentClient({
    baseUrl: "https://ftdp-node-production.up.railway.app",
    agentKey: "ftdp_agt_testkey1234567890",
    actorId: "agent-1",
    fetchImpl: mockFetch,
    x402Pay: async (req) => {
      paidMemo = req.memo;
      return { nonce: req.nonce, txSignature: "5xTestSolanaSig1111111111111111111111" };
    },
  });

  // 1. x402 auto-settlement flow (402 -> pay -> retry -> 200)
  const settled = await client.queryUnion("du_topnews_crypto_pulse", { topic: "crypto" });
  assert.equal(callCount, 2);
  assert.equal(paidMemo, "ftdp:x402:du_abcdef1234567890");
  assert.equal(settled.settled, true);

  // 2. Vercel AI SDK adapter
  const vercelTools = createVercelAiTools(client);
  assert.equal(Object.keys(vercelTools).length, 13);
  const unionsRes = (await vercelTools.ftdp_list_unions.execute({})) as Array<{ id: string }>;
  assert.equal(unionsRes[0].id, "du_topnews_crypto_pulse");

  // 3. OpenAI Agents SDK adapter
  const openaiTools = createOpenAiAgentTools(client);
  assert.equal(openaiTools.length, 13);
  assert.equal(openaiTools[0].type, "function");
  const whoamiRes = (await openaiTools.find((t) => t.name === "ftdp_whoami")!.execute({})) as { ok: boolean };
  assert.equal(whoamiRes.ok, true);

  // 4. LangGraph adapter
  const lgTools = createLangGraphTools(client);
  assert.equal(lgTools.length, 13);
  const kyaJson = await lgTools.find((t) => t.name === "ftdp_get_kya_reputation")!.invoke({ actorId: "agent-1" });
  assert.equal(JSON.parse(kyaJson).data.tier, "trusted");
});

test("H14: FtdpAgentClient.queryUnion rejects tampered amountBaseUnits/amountRaw, program recipients, and expired quotes before calling x402Pay", async () => {
  const makeClient = (req: X402PaymentRequirements) => {
    let payCalled = false;
    const client = new FtdpAgentClient({
      baseUrl: "https://ftdp-node-production.up.railway.app",
      maxPriceUsdc: 1.0,
      fetchImpl: async () =>
        new Response(JSON.stringify({ error: "payment_required", paymentRequirements: req }), {
          status: 402,
          headers: { "Content-Type": "application/json" },
        }),
      x402Pay: async () => {
        payCalled = true;
        return { nonce: req.nonce, txSignature: "sig" };
      },
    });
    return { client, wasPayCalled: () => payCalled };
  };

  const validBase: X402PaymentRequirements = {
    scheme: "exact-solana-spl",
    network: "solana:mainnet-beta",
    mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    recipient: "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui",
    amountUsdc: 0.29, // classic IEEE-754 drift case: 0.29 * 1e6 === 289999.99999999994
    amountRaw: "290000",
    amountBaseUnits: "290000",
    nonce: "du_h14_test",
    memo: "ftdp:x402:du_h14_test",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    revenueSplit: { publishersPct: 96.5, protocolPct: 3.5 },
  };

  // Inflated amountBaseUnits ($100 while amountUsdc says $0.29)
  const inflatedBase = makeClient({ ...validBase, amountBaseUnits: "100000000" });
  await assert.rejects(() => inflatedBase.client.queryUnion("du_test"), /amountBaseUnits/i);
  assert.equal(inflatedBase.wasPayCalled(), false);

  // Mismatched amountRaw
  const inflatedRaw = makeClient({ ...validBase, amountRaw: "290001" });
  await assert.rejects(() => inflatedRaw.client.queryUnion("du_test"), /amountRaw/i);
  assert.equal(inflatedRaw.wasPayCalled(), false);

  // Executable program ID as recipient
  const progRecipient = makeClient({ ...validBase, recipient: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" });
  await assert.rejects(() => progRecipient.client.queryUnion("du_test"), /recipient/i);
  assert.equal(progRecipient.wasPayCalled(), false);

  // Off-curve PDA recipient rejected unless explicitly pinned
  const offCurveRecipient = makeClient({ ...validBase, recipient: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs" });
  await assert.rejects(() => offCurveRecipient.client.queryUnion("du_test"), /recipient/i);
  assert.equal(offCurveRecipient.wasPayCalled(), false);

  // Explicit expectedRecipient pin allows a known non-program PDA treasury
  let pinnedPaid = false;
  const pinnedClient = new FtdpAgentClient({
    baseUrl: "https://ftdp-node-production.up.railway.app",
    maxPriceUsdc: 1.0,
    expectedRecipient: "CRQJwDUwACWJLPNTn6aP14RyprA69jiEXUJuGxuUDQdH",
    fetchImpl: async (_url, init) => {
      const hdrs = (init?.headers || {}) as Record<string, string>;
      if (!hdrs["X-Payment"]) {
        return new Response(
          JSON.stringify({ paymentRequirements: { ...validBase, recipient: "CRQJwDUwACWJLPNTn6aP14RyprA69jiEXUJuGxuUDQdH" } }),
          { status: 402 }
        );
      }
      return new Response(JSON.stringify({ settled: true }), { status: 200 });
    },
    x402Pay: async () => {
      pinnedPaid = true;
      return { nonce: validBase.nonce, txSignature: "sig" };
    },
  });
  const pinnedRes = await pinnedClient.queryUnion("du_test");
  assert.equal(pinnedPaid, true);
  assert.equal(pinnedRes.settled, true);

  // Expired quote
  const expired = makeClient({ ...validBase, expiresAt: new Date(Date.now() - 10_000).toISOString() });
  await assert.rejects(() => expired.client.queryUnion("du_test"), /expired/i);
  assert.equal(expired.wasPayCalled(), false);

  // Valid 0.29 USDC with exact integer base units succeeds without float drift
  let paid = false;
  const okClient = new FtdpAgentClient({
    baseUrl: "https://ftdp-node-production.up.railway.app",
    maxPriceUsdc: 1.0,
    fetchImpl: async (_url, init) => {
      const hdrs = (init?.headers || {}) as Record<string, string>;
      if (!hdrs["X-Payment"]) {
        return new Response(JSON.stringify({ paymentRequirements: validBase }), { status: 402 });
      }
      return new Response(JSON.stringify({ settled: true }), { status: 200 });
    },
    x402Pay: async () => {
      paid = true;
      return { nonce: validBase.nonce, txSignature: "sig" };
    },
  });
  const res = await okClient.queryUnion("du_test");
  assert.equal(paid, true);
  assert.equal(res.settled, true);
});

test("@ftdp/agent-sdk dual ESM + CJS build loads cleanly via native import()", async () => {
  const esmEntry = path.resolve(__dirname, "../esm/index.js");
  assert.ok(fs.existsSync(esmEntry), `Missing ESM entry at ${esmEntry}`);
  const nativeImport = new Function("u", "return import(u)") as (u: string) => Promise<Record<string, unknown>>;
  const mod = await nativeImport(`file://${esmEntry.replace(/\\/g, "/")}`);
  assert.equal(typeof mod.FtdpAgentClient, "function");
  assert.equal(typeof mod.createVercelAiTools, "function");
  assert.equal(typeof mod.createOpenAiAgentTools, "function");
  assert.equal(typeof mod.createLangGraphTools, "function");
});
