import test from "node:test";
import assert from "node:assert/strict";
import nodeCrypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { FunctionFragment, Interface, Wallet } from "ethers";
import {
  ACCESS_PERMISSIONS_ABI,
  ACCESS_PERMISSIONS_COMPILED_ABI,
  ADMIN_SPLITTER_ABI,
  ADMIN_SPLITTER_COMPILED_ABI,
  anchorInstructionDiscriminator,
  buildAdminModifySharesInstruction,
  buildAdminWithdrawInstruction,
  buildSplRegisterInstruction,
  buildSplWithdrawInstruction,
  CLIENT_CONFIG_ABI,
  CLIENT_CONFIG_COMPILED_ABI,
  ConsentMerkleTree,
  DATA_UNION_FACTORY_ABI,
  DATA_UNION_FACTORY_COMPILED_ABI,
  decodeBase58,
  decryptDatasetPayload,
  deriveAdminUnionPdas,
  deriveAssociatedTokenAddress,
  deriveScopedDatasetKeyHex,
  deriveSplUnionPdas,
  encodeAvailableAllotmentCall,
  encodeBase58,
  encodeWithdrawAllCall,
  encryptDatasetPayload,
  ETH_MAINNET_USDC_ADDRESS,
  findProgramAddressSync,
  FTDP_SLS_V2_ABIS,
  hashUserId,
  isClaimableSolanaWallet,
  isOnEd25519Curve,
  isValidPayoutWallet,
  isValidSolanaPubkey,
  MARKET_ABI,
  MARKET_COMPILED_ABI,
  normalizeDomainInput,
  normalizeOptInFlags,
  signSetBeneficiaryMeta,
  signSetSharesMultiMeta,
  SOLANA_DEVNET_PROGRAMS,
  SOLANA_MAINNET_PROGRAMS,
  SOLANA_MAINNET_USDC_MINT,
  SolanaDataUnionClient,
  SPL_TOKEN_PROGRAM_ID,
  SPLITTER_SELECTORS,
  STANDARD_CONSENT_FLAG_DEFINITIONS,
  STANDARD_CONSENT_FLAGS,
  SYSTEM_PROGRAM_ID,
} from "../index";

test("ConsentMerkleTree builds deterministic roots and verifies proofs", () => {
  const u1 = hashUserId("panorama", "alice");
  const u2 = hashUserId("panorama", "bob");
  const u3 = hashUserId("top-news", "carol");

  const treeA = new ConsentMerkleTree([
    { uidHash: u1, flags: STANDARD_CONSENT_FLAGS.NEWS_DATA_UNION | STANDARD_CONSENT_FLAGS.AI_TRAINING },
    { uidHash: u2, flags: STANDARD_CONSENT_FLAGS.ANALYTICS },
    { uidHash: u3, flags: STANDARD_CONSENT_FLAGS.NEWS_DATA_UNION },
  ]);

  // Reverse input order must yield identical root
  const treeB = new ConsentMerkleTree([
    { uidHash: u3, flags: STANDARD_CONSENT_FLAGS.NEWS_DATA_UNION },
    { uidHash: u2, flags: STANDARD_CONSENT_FLAGS.ANALYTICS },
    { uidHash: u1, flags: STANDARD_CONSENT_FLAGS.NEWS_DATA_UNION | STANDARD_CONSENT_FLAGS.AI_TRAINING },
  ]);

  assert.equal(treeA.root, treeB.root);

  const proof1 = treeA.getProof(u1);
  assert.ok(proof1);
  assert.equal(ConsentMerkleTree.verify(proof1.proof, treeA.root, u1, proof1.flags), true);
  assert.equal(ConsentMerkleTree.verify(proof1.proof, treeA.root, u1, 999n), false);
});

test("EIP-712 helpers sign SetSharesMulti and SetBeneficiary payloads cleanly", async () => {
  const wallet = new Wallet("0x" + "11".repeat(32));
  const splitterAddress = "0x000000000000000000000000000000000000dEaD";

  const sharesSig = await signSetSharesMultiMeta(wallet, {
    splitterAddress,
    chainId: 1n,
    updates: [{ shareholder: wallet.address, shares: 500n }],
    nonce: 0n,
    deadline: 1999999999n,
  });
  assert.equal(sharesSig.r.length, 66);
  assert.equal(sharesSig.s.length, 66);
  assert.ok(sharesSig.v === 27 || sharesSig.v === 28);

  const benSig = await signSetBeneficiaryMeta(wallet, {
    splitterAddress,
    chainId: 1n,
    user: wallet.address,
    beneficiary: "0x000000000000000000000000000000000000bEEF",
    nonce: 0n,
    deadline: 1999999999n,
  });
  assert.equal(benSig.r.length, 66);
  assert.ok(benSig.v === 27 || benSig.v === 28);
});

test("SolanaDataUnionClient builds admin modify_shares and SPL transfer-hook withdraw plans", () => {
  const prog = "FTDP111111111111111111111111111111111111111";
  const pda = "Cmmt111111111111111111111111111111111111111";
  const mint = "CmtM111111111111111111111111111111111111111";
  const owner = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
  const user = "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs";

  assert.equal(isValidSolanaPubkey(owner), true);
  assert.equal(isValidSolanaPubkey("0x1234"), false);
  // Must enforce exact 32-byte Base58 decoded length (not just regex 32..44 chars)
  assert.equal(isValidSolanaPubkey("1".repeat(44)), false);
  assert.equal(isValidSolanaPubkey("z".repeat(44)), false);
  assert.equal(encodeBase58(decodeBase58(owner)), owner);
  assert.equal(SOLANA_MAINNET_PROGRAMS.usdcMint, SOLANA_MAINNET_USDC_MINT);
  assert.equal(SOLANA_MAINNET_PROGRAMS.ethereumUsdcAddress, ETH_MAINNET_USDC_ADDRESS);
  assert.equal(STANDARD_CONSENT_FLAG_DEFINITIONS.length, 5);
  assert.equal(isValidPayoutWallet("solana-usdc", owner), true);
  assert.equal(isValidPayoutWallet("solana-usdc", "1".repeat(44)), false);
  assert.equal(isValidPayoutWallet("ethereum-usdc", ETH_MAINNET_USDC_ADDRESS), true);
  assert.equal(isValidPayoutWallet("ethereum-usdc", owner), false);
  assert.equal(normalizeDomainInput("https://Example.COM/path"), "example.com");
  assert.throws(() => normalizeOptInFlags([{ bit: -1, name: "Bad", description: "" }]));
  assert.throws(() => normalizeOptInFlags([{ bit: 256, name: "Bad", description: "" }]));
  assert.throws(() =>
    normalizeOptInFlags([
      { bit: 1, name: "A", description: "" },
      { bit: 1, name: "B", description: "" },
    ])
  );

  const adminClient = new SolanaDataUnionClient({
    cluster: "mainnet-beta",
    programId: prog,
    splitterPda: pda,
    variant: "admin",
  });
  const plans = adminClient.buildAdminShareUpdates(owner, [{ shareholder: user, shares: "300" }]);
  assert.equal(plans.length, 1);
  assert.equal(plans[0].instruction, "modify_shares");
  assert.equal(plans[0].args.shares, "300");

  const splClient = new SolanaDataUnionClient({
    cluster: "mainnet-beta",
    programId: prog,
    splitterPda: pda,
    variant: "spl-transfer-hook",
    shareMint: mint,
  });
  const withdrawPlan = splClient.buildWithdrawPlan({ userPubkey: user, tokenIndex: 1, amount: "0" });
  assert.equal(withdrawPlan.instruction, "withdraw");
  assert.equal(withdrawPlan.args.tokenIndex, 1);
  assert.equal(withdrawPlan.accounts.mint, mint);
  assert.throws(() => splClient.buildAdminShareUpdates(owner, [{ shareholder: user, shares: "300" }]));
});

test("ConsentMerkleTree normalizes uidHash casing deterministically and decryptDatasetPayload validates key length", () => {
  const u1 = hashUserId("panorama", "alice");
  const u2 = hashUserId("panorama", "bob");
  const tLower = new ConsentMerkleTree([
    { uidHash: u1.toLowerCase(), flags: 2n },
    { uidHash: u2.toLowerCase(), flags: 4n },
  ]);
  const tMixed = new ConsentMerkleTree([
    { uidHash: u1.toUpperCase().replace("0X", "0x"), flags: 2n },
    { uidHash: u2.toLowerCase(), flags: 4n },
  ]);
  assert.equal(tLower.root, tMixed.root);

  // Duplicate uidHash entries rejected (L7)
  assert.throws(
    () =>
      new ConsentMerkleTree([
        { uidHash: u1.toLowerCase(), flags: 2n },
        { uidHash: u1.toUpperCase().replace("0X", "0x"), flags: 4n },
      ]),
    /Duplicate uidHash/
  );

  const key = deriveScopedDatasetKeyHex("sdk-master-secret", "0xdep1", "0xdata1");
  const env = encryptDatasetPayload({ ok: true }, key, "0xdep1:0xdata1");
  assert.throws(() => decryptDatasetPayload(env, "abcd", "0xdep1:0xdata1"), /32 bytes/);
  // M1: reject truncated authTag or wrong IV length
  assert.throws(() => decryptDatasetPayload({ ...env, authTagHex: "00".repeat(4) }, key, "0xdep1:0xdata1"), /16 bytes/);
  assert.throws(() => decryptDatasetPayload({ ...env, ivHex: "00".repeat(16) }, key, "0xdep1:0xdata1"), /12 bytes/);
});

test("Client-side AES-256-GCM dataset encryption enforces context AAD and detects tampering", () => {
  const key = deriveScopedDatasetKeyHex("sdk-master-secret", "0xdep1", "0xdata1");
  const ctx = "0xdep1:0xdata1";
  const envelope = encryptDatasetPayload({ records: 42, topic: "news" }, key, ctx);

  const decrypted = decryptDatasetPayload<{ records: number; topic: string }>(envelope, key, ctx);
  assert.equal(decrypted.records, 42);
  assert.equal(decrypted.topic, "news");

  // Wrong context must fail
  assert.throws(() => decryptDatasetPayload(envelope, key, "0xdep2:0xdata1"));
  // Tampered auth tag must fail
  const tampered = { ...envelope, authTagHex: "00".repeat(16) };
  assert.throws(() => decryptDatasetPayload(tampered, key, ctx));
});

test("Embeddable <head> snippet classifies PII, hard-blocks secrets/passwords/auth cookies, and posts to /v1/records", async () => {
  const snippetPath = path.resolve(__dirname, "..", "ftdp-snippet.js");
  assert.ok(fs.existsSync(snippetPath), `Expected built snippet at ${snippetPath}`);
  const source = fs.readFileSync(snippetPath, "utf8");

  const capturedRequests: Array<{ url: string; body: Record<string, unknown> }> = [];
  const sandbox: Record<string, unknown> = {
    crypto: globalThis.crypto,
    TextEncoder,
    URLSearchParams,
    fetch: async (url: string, init?: { body?: string }) => {
      capturedRequests.push({
        url,
        body: JSON.parse(init?.body || "{}"),
      });
      return { ok: true, status: 201, json: async () => ({ accepted: true }) };
    },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox);

  const FTDP = sandbox.FTDP as {
    _classifyFormFields: (
      fields: Array<{ name: string; type?: string; value: string; ignore?: boolean }>,
      extraPii?: string[]
    ) => { anon: Record<string, string>; pii: Record<string, string> };
    _extractSafeCookies: (
      cookieStr: string,
      allowed?: string[]
    ) => { presentKeys: string[]; values: Record<string, string> };
    _extractUtmParams: (search: string) => Record<string, string>;
    init: (cfg: Record<string, unknown>) => unknown;
    track: (eventName: string, anon?: Record<string, unknown>, pii?: Record<string, unknown>) => Promise<unknown>;
  };

  // 1. Form field classification: hard-block passwords/payment/secrets, segregate PII vs anon
  const classified = FTDP._classifyFormFields(
    [
      { name: "plan", type: "select-one", value: "pro" },
      { name: "topic", type: "text", value: "open-protocols" },
      { name: "email", type: "email", value: "alice@example.com" },
      { name: "phone", type: "tel", value: "+1-555-0100" },
      { name: "full_name", type: "text", value: "Alice" },
      { name: "member_handle", type: "text", value: "@alice" },
      { name: "password", type: "password", value: "SuperSecret123!" },
      { name: "cvv", type: "text", value: "999" },
      { name: "credit_card", type: "text", value: "4111-1111" },
      { name: "ssn", type: "text", value: "123-45-6789" },
      { name: "csrf_token", type: "hidden", value: "tok_xyz" },
      { name: "resume", type: "file", value: "cv.pdf" },
      { name: "internal_note", type: "text", value: "skip-me", ignore: true },
    ],
    ["member_handle"]
  );

  assert.deepEqual({ ...classified.anon }, { plan: "pro", topic: "open-protocols" });
  assert.deepEqual(
    { ...classified.pii },
    {
      email: "alice@example.com",
      phone: "+1-555-0100",
      full_name: "Alice",
      member_handle: "@alice",
    }
  );
  for (const forbidden of ["password", "cvv", "credit_card", "ssn", "csrf_token", "resume", "internal_note"]) {
    assert.equal(Object.prototype.hasOwnProperty.call(classified.anon, forbidden), false);
    assert.equal(Object.prototype.hasOwnProperty.call(classified.pii, forbidden), false);
  }

  // 2. Cookie sanitization: hard-block auth/session/jwt/csrf/refresh/admin/wallet cookies; presentKeys restricted to allowedCookies (M4)
  const cookies = FTDP._extractSafeCookies(
    "session_id=abc; jwt=eyJ123; auth_token=secret; csrf_token=xyz; refresh=tok; wallet=sol; theme=dark; locale=en-US; ab_bucket=B",
    ["theme", "locale"]
  );
  assert.deepEqual([...cookies.presentKeys], ["theme", "locale"]);
  assert.deepEqual({ ...cookies.values }, { theme: "dark", locale: "en-US" });

  // 3. UTM parameter extraction
  const utm = FTDP._extractUtmParams("?utm_source=newsletter&utm_campaign=launch&ref=ignore");
  assert.deepEqual({ ...utm }, { utm_source: "newsletter", utm_campaign: "launch" });

  // 4. End-to-end FTDP.init + setConsent + FTDP.track emits POST /v1/records with segregated anon, payoutRail & pii
  const FTDPFull = FTDP as typeof FTDP & { setConsent: (f: string) => unknown };
  FTDPFull.init({
    endpoint: "https://node.fairtradedata.org/",
    deploymentId: "0x" + "ab".repeat(32),
    namespace: "example.com",
    userId: "user-42",
    payoutRail: "solana-usdc",
    contributorWallet: "0x90F79bf6EB2c4f870365E785982E1f101E93b906",
    consentFlags: "0",
    autoCapture: { pageViews: true },
  });
  // Zero consent blocks explicit track() and initial page_view
  const skipped = (await FTDPFull.track("form_submit", { fields: classified.anon }, classified.pii)) as {
    skipped?: boolean;
  };
  assert.equal(skipped.skipped, true);
  assert.equal(capturedRequests.length, 0);

  // Granting consent via setConsent() triggers deferred initial page_view and enables track()
  FTDPFull.setConsent("7");
  for (let i = 0; i < 50 && capturedRequests.length === 0; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(capturedRequests.length, 1);
  assert.equal((capturedRequests[0].body.anon as Record<string, string>).event, "page_view");
  assert.equal((capturedRequests[0].body.anon as Record<string, string>).payoutRail, "solana-usdc");

  await FTDPFull.track("form_submit", { fields: classified.anon }, classified.pii);

  assert.equal(capturedRequests.length, 2);
  assert.equal(capturedRequests[1].url, "https://node.fairtradedata.org/v1/records");
  assert.equal(capturedRequests[1].body.flags, "7");
  assert.deepEqual((capturedRequests[1].body.pii as Record<string, string>).email, "alice@example.com");
  assert.equal(
    (capturedRequests[1].body.anon as Record<string, string>).contributorWallet,
    "0x90F79bf6EB2c4f870365E785982E1f101E93b906"
  );
  assert.equal((capturedRequests[1].body.anon as Record<string, string>).payoutRail, "solana-usdc");
});

test("ftdp-snippet.js v1.2.0 auto-extracts news topics, scrubs PII, tracks SPA routes, outbound clicks, search, and read completion", async () => {
  const snippetPath = path.resolve(__dirname, "..", "ftdp-snippet.js");
  const source = fs.readFileSync(snippetPath, "utf8");

  const capturedRequests: Array<{ url: string; body: Record<string, unknown> }> = [];
  const docListeners: Record<string, Array<(ev: unknown) => void>> = {};
  const winListeners: Record<string, Array<(ev: unknown) => void>> = {};
  const lsStore = new Map<string, string>([
    ["ftdp_anon_id", "anon-returning-reader-1"],
    ["ftdp_visit_count", "2"],
    ["ftdp_last_visit_ts", String(Date.now() - 60 * 60 * 1000)],
  ]);

  let currentPathname = "/technology/ai-chip-supply-2026";
  let currentSearch = "?utm_source=x.com&utm_medium=social";
  let currentTitle = "AI Chip Supply Jumps in 2026 | Top News";
  let currentSection = "Artificial Intelligence";

  const mockDoc = {
    referrer: "https://news.ycombinator.com/item?id=12345",
    cookie: "theme=dark; session_id=secret123; _ga=GA1.1.123456.789",
    visibilityState: "visible",
    get title() {
      return currentTitle;
    },
    documentElement: { scrollHeight: 2000 },
    addEventListener(evt: string, cb: (ev: unknown) => void) {
      (docListeners[evt] = docListeners[evt] || []).push(cb);
    },
    querySelector(sel: string) {
      if (sel === 'meta[property="article:section"]') {
        return { getAttribute: () => currentSection };
      }
      if (sel === 'meta[property="og:type"]') {
        return { getAttribute: () => "article" };
      }
      if (sel === 'meta[property="og:title"]') {
        return { getAttribute: () => currentTitle };
      }
      if (sel === 'meta[name="keywords"]') {
        return { getAttribute: () => "semiconductors, cloud-compute, 2026" };
      }
      return null;
    },
    querySelectorAll(sel: string) {
      if (sel === 'script[type="application/ld+json"]') {
        return [
          {
            textContent: JSON.stringify({
              "@type": "NewsArticle",
              headline: currentTitle,
              articleSection: currentSection,
              keywords: ["ai-chips", "hardware"],
            }),
          },
        ];
      }
      if (sel === 'meta[property="article:tag"]') {
        return [{ getAttribute: () => "GPU" }];
      }
      return [];
    },
  };

  const mockLocation = {
    hostname: "topnews.example",
    get pathname() {
      return currentPathname;
    },
    get search() {
      return currentSearch;
    },
    get href() {
      return `https://topnews.example${currentPathname}${currentSearch}`;
    },
  };

  const mockHistory = {
    pushState(_state: unknown, _title: string, url: string) {
      const [p, q] = url.split("?");
      currentPathname = p || "/";
      currentSearch = q ? `?${q}` : "";
    },
    replaceState(_state: unknown, _title: string, url: string) {
      const [p, q] = url.split("?");
      currentPathname = p || "/";
      currentSearch = q ? `?${q}` : "";
    },
  };

  const mockWindow: Record<string, unknown> = {
    innerWidth: 1280,
    innerHeight: 800,
    scrollY: 0,
    crypto: globalThis.crypto,
    TextEncoder,
    URL,
    URLSearchParams,
    Date,
    setTimeout: (fn: () => void) => {
      fn();
      return 1;
    },
    setInterval: () => 1,
    localStorage: {
      getItem: (k: string) => (lsStore.has(k) ? lsStore.get(k)! : null),
      setItem: (k: string, v: string) => {
        lsStore.set(k, String(v));
      },
    },
    navigator: { language: "en-US", userAgent: "Mozilla/5.0" },
    document: mockDoc,
    location: mockLocation,
    history: mockHistory,
    addEventListener(evt: string, cb: (ev: unknown) => void) {
      (winListeners[evt] = winListeners[evt] || []).push(cb);
    },
    fetch: async (url: string, init?: { body?: string }) => {
      capturedRequests.push({ url, body: JSON.parse(init?.body || "{}") });
      return { ok: true, status: 201, json: async () => ({ accepted: true }) };
    },
  };
  mockWindow.window = mockWindow;
  mockWindow.globalThis = mockWindow;

  vm.runInNewContext(source, mockWindow);
  const FTDP = mockWindow.FTDP as {
    version: string;
    _sanitizeText: (s: string, max?: number) => string;
    _classifyTrafficChannel: (ref: string, utm: Record<string, string>, host: string) => string;
    _extractArticleContext: (doc: unknown, loc: unknown) => { topic: string; topics: string[]; contentType: string; title?: string };
    _importPriorFirstPartyCookies: (cookieStr: string, allowed?: string[]) => {
      piiFields: number;
      priorUtm: Record<string, string>;
      priorTopics: string[];
      safePreferences: Record<string, string>;
      priorAnalyticsProviders: string[];
      hadPriorAnalyticsCookie: boolean;
      inferredTrafficChannel: string;
      importedFieldCount: number;
      blockedSensitiveCount: number;
    };
    _resolveCookieBridgeHash: (
      cookieStr: string,
      deploymentId: string
    ) => Promise<{ matched: boolean; provider: string; uidHash: string } | null>;
    init: (cfg: Record<string, unknown>) => unknown;
    trackStoryAction: (action: string, payload?: Record<string, unknown>) => Promise<unknown>;
  };

  assert.equal(FTDP.version, "1.8.0");

  // 1b. Zero-PII First-Party Prior-Cookie Importer (v1.3.0)
  const importedCookies = FTDP._importPriorFirstPartyCookies(
    "session_id=secret123; auth_jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.abc; user_email=alice@example.com; _ga=GA1.1.999999.888888; _shopify_y=shop-secret-id; utm_source=substack; utm_medium=newsletter; preferred_topic=ai-policy,clean-energy; leak_cookie=bob@corp.io; theme=dark"
  );
  assert.equal(importedCookies.piiFields, 0);
  assert.equal(importedCookies.hadPriorAnalyticsCookie, true);
  assert.deepEqual(Array.from(importedCookies.priorAnalyticsProviders), ["ga4", "shopify"]);
  assert.equal(importedCookies.priorUtm.utm_source, "substack");
  assert.equal(importedCookies.priorUtm.utm_medium, "newsletter");
  assert.equal(importedCookies.inferredTrafficChannel, "newsletter");
  assert.deepEqual(Array.from(importedCookies.priorTopics), ["ai-policy", "clean-energy"]);
  assert.equal(importedCookies.safePreferences.theme, "dark");
  assert.ok(importedCookies.blockedSensitiveCount >= 4);
  const serializedImport = JSON.stringify(importedCookies);
  assert.ok(!serializedImport.includes("secret123"));
  assert.ok(!serializedImport.includes("eyJhbGci"));
  assert.ok(!serializedImport.includes("alice@example.com"));
  assert.ok(!serializedImport.includes("bob@corp.io"));
  assert.ok(!serializedImport.includes("999999"));
  assert.ok(!serializedImport.includes("shop-secret-id"));

  // 1. PII scrubber strips emails, formatted/unformatted phones, SSNs, API keys, and card numbers
  assert.equal(
    FTDP._sanitizeText("Contact alice@example.com or 555-123-4567 SSN 123-45-6789 card 4111-1111-1111-1111"),
    "Contact [redacted-email] or [redacted-phone] SSN [redacted-ssn] card [redacted-card]"
  );
  assert.equal(
    FTDP._sanitizeText("Call 4155551234 key sk-proj-1234567890abcdef tok ghp_1234567890abcdefghij"),
    "Call [redacted-phone] key [redacted-secret] tok [redacted-secret]"
  );
  // M5: reject non-HTTPS endpoint outside localhost
  assert.throws(() => FTDP.init({ endpoint: "http://evil.example.com", deploymentId: "0x" + "cd".repeat(32) }), /https:\/\//i);

  // 2. Traffic channel classification
  assert.equal(FTDP._classifyTrafficChannel("https://www.google.com/search?q=ai", {}, "topnews.example"), "search");
  assert.equal(FTDP._classifyTrafficChannel("https://news.ycombinator.com/", {}, "topnews.example"), "social");
  assert.equal(FTDP._classifyTrafficChannel("", { utm_medium: "newsletter" }, "topnews.example"), "newsletter");
  assert.equal(FTDP._classifyTrafficChannel("https://partner.org/story", {}, "topnews.example"), "referral");
  assert.equal(FTDP._classifyTrafficChannel("", {}, "topnews.example"), "direct");

  // 3. Init with returning reader & autoCapture emits rich page_view with auto-extracted topic + cohorts
  FTDP.init({
    endpoint: "https://node.fairtradedata.org",
    deploymentId: "0x" + "cd".repeat(32),
    namespace: "topnews.example",
    payoutRail: "solana-usdc",
    consentFlags: "11",
    autoCapture: { pageViews: true, clicks: true, scrollDepth: true, forms: true, cookies: true },
  });
  await new Promise((r) => setTimeout(r, 15));

  assert.ok(capturedRequests.length >= 2);
  assert.equal((capturedRequests[0].body.meta as Record<string, unknown>).schemaVersion, "1.0.0");
  const pvAnon = capturedRequests[0].body.anon as Record<string, unknown>;
  assert.equal(pvAnon.event, "page_view");
  assert.equal(pvAnon.topic, "artificial-intelligence");
  assert.equal(pvAnon.contentType, "article");
  assert.equal(pvAnon.isReturningReader, true);
  assert.equal(pvAnon.visitCount, 3);
  assert.equal(pvAnon.deviceClass, "desktop");
  assert.equal(pvAnon.trafficChannel, "social");
  assert.equal(pvAnon.language, "en-US");
  assert.equal(pvAnon.snippetVersion, "1.8.0");
  assert.equal(pvAnon.cookieBridgeMatched, true);
  assert.equal(pvAnon.cookieBridgeProvider, "ga4");
  const priorAnon = capturedRequests[1].body.anon as Record<string, unknown>;
  assert.equal(priorAnon.event, "prior_cookie_import");
  assert.equal(priorAnon.piiFields, 0);
  assert.equal(priorAnon.blockedSensitiveCount, 1);

  // Verify Salted SHA-256 Cookie Bridge computes exact parity hash & NEVER leaks raw _ga cookie
  const depForBridge = "0x" + "cd".repeat(32);
  const expectedBridgeHash =
    "0x" +
    nodeCrypto
      .createHash("sha256")
      .update(`${depForBridge}:visitor:123456.789`)
      .digest("hex");
  const bridged = await FTDP._resolveCookieBridgeHash(
    "_ga=GA1.1.123456.789; session_token=super-secret",
    depForBridge
  );
  assert.ok(bridged);
  assert.equal(bridged.matched, true);
  assert.equal(bridged.provider, "ga4");
  assert.equal(bridged.uidHash, expectedBridgeHash);
  assert.equal((capturedRequests[0].body.meta as Record<string, unknown>).uidHash, expectedBridgeHash);
  assert.ok(!JSON.stringify(capturedRequests).includes("123456.789"), "Raw _ga client ID MUST NEVER appear in requests");

  // 4. Outbound link click emits outbound_click with host + path (and strips query string)
  const outboundTarget = {
    tagName: "A",
    id: "story-1",
    textContent: "Read full report on Reuters",
    hasAttribute: () => false,
    getAttribute: (k: string) => (k === "href" ? "https://www.reuters.com/world/tech-brief?email=leak@test.com" : ""),
    closest: () => outboundTarget,
  };
  docListeners.click[0]({ target: outboundTarget });
  await new Promise((r) => setTimeout(r, 15));

  const outAnon = capturedRequests[capturedRequests.length - 1].body.anon as Record<string, unknown>;
  assert.equal(outAnon.event, "outbound_click");
  assert.equal(outAnon.destinationHost, "www.reuters.com");
  assert.equal(outAnon.destinationPath, "/world/tech-brief");
  assert.equal(outAnon.topic, "artificial-intelligence");

  // 5. Search form submission emits sanitized search_query (scrubbing embedded emails)
  const searchForm = {
    id: "site-search",
    elements: [{ name: "q", type: "search", value: "fed rates alice@example.com", hasAttribute: () => false }],
    hasAttribute: () => false,
    getAttribute: (k: string) => (k === "role" ? "search" : ""),
  };
  docListeners.submit[0]({ target: searchForm });
  await new Promise((r) => setTimeout(r, 15));

  const searchAnon = capturedRequests[capturedRequests.length - 1].body.anon as Record<string, unknown>;
  assert.equal(searchAnon.event, "search_query");
  assert.equal(searchAnon.query, "fed rates [redacted-email]");
  assert.equal(searchAnon.topic, "artificial-intelligence");

  // 6. Scroll + SPA pushState flushes previous route scroll_depth with topic and emits new SPA page_view
  const countBeforeSpa = capturedRequests.length;
  mockWindow.scrollY = 960; // 960 / (2000 - 800) = 80%
  winListeners.scroll[0]({});
  currentSection = "Finance";
  currentTitle = "Fed Holds Rates Steady | Top News";
  mockHistory.pushState({}, "", "/finance/fed-rates-steady");
  await new Promise((r) => setTimeout(r, 15));

  const eventsAfterSpa = capturedRequests.slice(countBeforeSpa).map((r) => r.body.anon as Record<string, unknown>);
  assert.equal(eventsAfterSpa.length, 2);
  assert.equal(eventsAfterSpa[0].event, "scroll_depth");
  assert.equal(eventsAfterSpa[0].path, "/technology/ai-chip-supply-2026");
  assert.equal(eventsAfterSpa[0].topic, "artificial-intelligence");
  assert.equal(eventsAfterSpa[0].maxScrollPct, 80);
  assert.equal(typeof eventsAfterSpa[0].activeReadSeconds, "number");

  assert.equal(eventsAfterSpa[1].event, "page_view");
  assert.equal(eventsAfterSpa[1].path, "/finance/fed-rates-steady");
  assert.equal(eventsAfterSpa[1].topic, "finance");
  assert.equal(eventsAfterSpa[1].isSpaNavigation, true);

  // 7. FTDP.trackStoryAction enriches custom story actions automatically
  await FTDP.trackStoryAction("story_upvote", { storyId: "tn-99", label: "Upvote by bob@test.com" });
  const storyAnon = capturedRequests[capturedRequests.length - 1].body.anon as Record<string, unknown>;
  assert.equal(storyAnon.event, "story_upvote");
  assert.equal(storyAnon.topic, "finance");
  assert.equal(storyAnon.label, "Upvote by [redacted-email]");
});

test("P0-4a ABI Drift Guard: every sdk/src/evm.ts ABI fragment matches compiled @ftdp/contracts artifacts", () => {
  const buildDir = path.resolve(__dirname, "../../../contracts/build");
  const hasCompiledBuild = fs.existsSync(buildDir);

  const pairs: Array<[string, readonly string[], string, readonly unknown[]]> = [
    ["ADMIN_SPLITTER_ABI", ADMIN_SPLITTER_ABI, "FtdpAdminSplitter", ADMIN_SPLITTER_COMPILED_ABI],
    ["DATA_UNION_FACTORY_ABI", DATA_UNION_FACTORY_ABI, "DataUnionFactory", DATA_UNION_FACTORY_COMPILED_ABI],
    ["ACCESS_PERMISSIONS_ABI", ACCESS_PERMISSIONS_ABI, "AccessPermissions", ACCESS_PERMISSIONS_COMPILED_ABI],
    ["MARKET_ABI", MARKET_ABI, "Market", MARKET_COMPILED_ABI],
    ["CLIENT_CONFIG_ABI", CLIENT_CONFIG_ABI, "ClientConfigManager", CLIENT_CONFIG_COMPILED_ABI],
  ];

  for (const [abiName, sdkAbi, contractName, bundledAbi] of pairs) {
    const rawAbi = hasCompiledBuild
      ? JSON.parse(fs.readFileSync(path.join(buildDir, `${contractName}.json`), "utf8")).abi
      : bundledAbi;
    const compiledIface = new Interface(rawAbi as never);
    const sdkIface = new Interface(sdkAbi);

    for (const frag of sdkIface.fragments) {
      if (FunctionFragment.isFragment(frag)) {
        const sig = frag.format("sighash");
        const compiled = compiledIface.getFunction(sig);
        assert.ok(compiled, `${abiName} declares unknown or mismatched function ${frag.format("full")} on ${contractName}`);
        const sdkOutputs = frag.outputs.map((o) => o.format("minimal"));
        const compiledOutputs = compiled.outputs.map((o) => o.format("minimal"));
        assert.deepEqual(
          sdkOutputs,
          compiledOutputs,
          `${abiName} return types for ${sig} drifted from ${contractName}`
        );
      } else if (frag.type === "event") {
        const sig = frag.format("sighash");
        assert.ok(
          compiledIface.getEvent(sig),
          `${abiName} declares unknown event ${frag.format("full")} on ${contractName}`
        );
      }
    }
  }

  // Verify releaseUnallocated() is strictly 0-argument and SLS v2 compiled ABIs are exported
  const adminIface = new Interface(ADMIN_SPLITTER_ABI);
  assert.ok(adminIface.getFunction("releaseUnallocated()"));
  assert.equal(SPLITTER_SELECTORS.availableAllotment, "0xaf8380b0");
  assert.equal(SPLITTER_SELECTORS.withdrawAll, "0x09cae2c8");
  assert.ok(encodeAvailableAllotmentCall(ETH_MAINNET_USDC_ADDRESS, ETH_MAINNET_USDC_ADDRESS).startsWith("0xaf8380b0"));
  assert.ok(encodeWithdrawAllCall(ETH_MAINNET_USDC_ADDRESS, ETH_MAINNET_USDC_ADDRESS).startsWith("0x09cae2c8"));
  assert.ok(Array.isArray(FTDP_SLS_V2_ABIS.Market) && FTDP_SLS_V2_ABIS.Market.length > 0);
  assert.ok(Array.isArray(FTDP_SLS_V2_ABIS.AccessPermissions) && FTDP_SLS_V2_ABIS.AccessPermissions.length > 0);
  assert.ok(Array.isArray(FTDP_SLS_V2_ABIS.ClientConfigManager) && FTDP_SLS_V2_ABIS.ClientConfigManager.length > 0);
});

test("P0-6 Solana PDA derivation, Anchor TransactionInstruction builders, and isClaimableSolanaWallet", () => {
  const creator = "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui";
  const user = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
  const offCurveMint = "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs";
  const shareMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

  // isClaimableSolanaWallet accepts real on-curve wallets and rejects executable program IDs & off-curve PDAs
  assert.equal(isClaimableSolanaWallet(creator), true);
  assert.equal(isClaimableSolanaWallet(user), true);
  assert.equal(isClaimableSolanaWallet(offCurveMint), false);
  assert.equal(isClaimableSolanaWallet(offCurveMint, { allowOffCurve: true }), true);
  assert.equal(isClaimableSolanaWallet(SYSTEM_PROGRAM_ID), false);
  assert.equal(isClaimableSolanaWallet(SPL_TOKEN_PROGRAM_ID), false);
  assert.equal(isClaimableSolanaWallet(SOLANA_MAINNET_PROGRAMS.adminUnion.programId), false);
  assert.equal(isClaimableSolanaWallet(SOLANA_MAINNET_PROGRAMS.splUnion.programId), false);
  assert.equal(isClaimableSolanaWallet(SOLANA_DEVNET_PROGRAMS.adminUnion.programId), false);
  assert.equal(isClaimableSolanaWallet(SOLANA_DEVNET_PROGRAMS.splUnion.programId), false);
  assert.equal(isClaimableSolanaWallet("0x1234"), false);

  // Derived PDAs must be valid 32-byte off-curve addresses
  const adminPdas = deriveAdminUnionPdas({
    programId: SOLANA_MAINNET_PROGRAMS.adminUnion.programId,
    splitterId: "ftdp-panorama-v1",
    creator,
    user,
  });
  assert.equal(isValidSolanaPubkey(adminPdas.splitterInfo), true);
  assert.equal(isOnEd25519Curve(decodeBase58(adminPdas.splitterInfo)), false);
  assert.equal(isClaimableSolanaWallet(adminPdas.splitterInfo), false);
  assert.equal(isValidSolanaPubkey(adminPdas.tokenStats), true);
  assert.equal(isValidSolanaPubkey(adminPdas.userInfo!), true);
  assert.equal(isValidSolanaPubkey(adminPdas.balanceInfo!), true);

  // Cross-check PDA derivation determinism
  const [pdaAgain, bumpAgain] = findProgramAddressSync(
    ["ftdp-panorama-v1", decodeBase58(creator)],
    SOLANA_MAINNET_PROGRAMS.adminUnion.programId
  );
  assert.equal(pdaAgain, adminPdas.splitterInfo);
  assert.equal(bumpAgain, adminPdas.splitterBump);

  // Derive USDC ATA and build real Anchor admin-union instructions
  const vaultUsdcAta = deriveAssociatedTokenAddress(adminPdas.splitterInfo, SOLANA_MAINNET_USDC_MINT);
  assert.equal(isValidSolanaPubkey(vaultUsdcAta), true);
  assert.equal(isOnEd25519Curve(decodeBase58(vaultUsdcAta)), false);

  const modIx = buildAdminModifySharesInstruction({
    programId: SOLANA_MAINNET_PROGRAMS.adminUnion.programId,
    signer: creator,
    splitterInfo: adminPdas.splitterInfo,
    shareholder: user,
    shares: 1000n,
    vaultTokenAccount: vaultUsdcAta,
  });
  assert.equal(modIx.programId, SOLANA_MAINNET_PROGRAMS.adminUnion.programId);
  assert.equal(modIx.keys.length, 6);
  assert.equal(modIx.data.length, 8 + 32 + 8);
  assert.deepEqual(modIx.data.subarray(0, 8), anchorInstructionDiscriminator("modify_shares"));

  const withdrawIx = buildAdminWithdrawInstruction({
    programId: SOLANA_MAINNET_PROGRAMS.adminUnion.programId,
    user,
    splitterInfo: adminPdas.splitterInfo,
    amount: 0n,
    payoutMint: SOLANA_MAINNET_USDC_MINT,
  });
  assert.equal(withdrawIx.keys.length, 9);
  assert.equal(withdrawIx.keys[8].pubkey, SPL_TOKEN_PROGRAM_ID);
  assert.equal(withdrawIx.data.length, 16);

  // Build real Anchor spl-union instructions
  const userShareAta = deriveAssociatedTokenAddress(user, shareMint);
  const splPdas = deriveSplUnionPdas({
    programId: SOLANA_MAINNET_PROGRAMS.splUnion.programId,
    shareMint,
    userTokenAccount: userShareAta,
  });
  assert.equal(isOnEd25519Curve(decodeBase58(splPdas.splitterInfo)), false);
  const regIx = buildSplRegisterInstruction({
    programId: SOLANA_MAINNET_PROGRAMS.splUnion.programId,
    payer: user,
    shareMint,
    shareTokenAccount: userShareAta,
  });
  assert.equal(regIx.keys.length, 6);
  assert.equal(regIx.data.length, 8 + 32);

  const splWithdrawIx = buildSplWithdrawInstruction({
    programId: SOLANA_MAINNET_PROGRAMS.splUnion.programId,
    user,
    shareMint,
    userShareTokenAccount: userShareAta,
    tokenIndex: 0,
    amount: 0n,
    splitMint: SOLANA_MAINNET_USDC_MINT,
  });
  assert.equal(splWithdrawIx.keys.length, 10);
  assert.equal(splWithdrawIx.data.length, 8 + 1 + 8);
});

test("P0-6 Dual ESM + CJS build loads cleanly via native ESM import()", async () => {
  const esmEntry = path.resolve(__dirname, "../esm/index.js");
  const esmAbis = path.resolve(__dirname, "../esm/abis.js");
  assert.ok(fs.existsSync(esmEntry), `Missing ESM build at ${esmEntry}`);
  assert.ok(fs.existsSync(esmAbis), `Missing ESM abis build at ${esmAbis}`);
  const nativeImport = new Function("u", "return import(u)") as (u: string) => Promise<Record<string, unknown>>;
  const mod = await nativeImport(`file://${esmEntry.replace(/\\/g, "/")}`);
  const abisMod = await nativeImport(`file://${esmAbis.replace(/\\/g, "/")}`);
  assert.equal(typeof mod.isClaimableSolanaWallet, "function");
  assert.equal(typeof mod.findProgramAddressSync, "function");
  assert.ok(Array.isArray(abisMod.MARKET_COMPILED_ABI));
  assert.ok(
    Array.isArray((mod.FTDP_SLS_V2_ABIS as Record<string, unknown>).AccessPermissions)
  );
});

test("Sprint 3B hardening: 32B pubkey checks, decodeBase58 caps, RPC https + streaming cap, ABI parity & strict domain", async () => {
  const {
    assertClaimableSolanaWalletOnChain,
    buildAdminAddUserInstruction,
  } = await import("../solana");
  const validPub = "11111111111111111111111111111111";

  // decodeBase58 rejects whitespace and >256 chars
  assert.throws(() => decodeBase58("1".repeat(257)));
  assert.throws(() => decodeBase58("111 111"));

  // PDA & instruction builders reject truncated/invalid pubkeys instead of emitting short data
  assert.throws(() => deriveAdminUnionPdas({ splitterInfo: "2", user: "3" }));
  assert.throws(() => deriveSplUnionPdas({ shareMint: "2" }));
  assert.throws(() =>
    buildAdminAddUserInstruction({ signer: validPub, splitterInfo: "2", user: "3", shares: 100n })
  );
  assert.throws(() =>
    buildAdminWithdrawInstruction({ user: "not-a-key!", splitterInfo: validPub })
  );
  assert.throws(() =>
    buildSplRegisterInstruction({ payer: validPub, shareMint: validPub, shareTokenAccount: "2" })
  );
  assert.throws(() =>
    buildSplWithdrawInstruction({ user: validPub, shareMint: validPub, userShareTokenAccount: "2" })
  );

  // RPC https enforcement (http allowed only on localhost/127.0.0.1/[::1]) and streaming 256 KiB cap
  const userPub = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
  await assert.rejects(() =>
    assertClaimableSolanaWalletOnChain("http://insecure.example.com", userPub)
  );
  await assert.rejects(() =>
    assertClaimableSolanaWalletOnChain("https://rpc.example.com", userPub, async () => {
      const stream = new ReadableStream({
        start(ctrl) {
          ctrl.enqueue(new Uint8Array(270_000));
          ctrl.close();
        },
      });
      return new Response(stream, { status: 200 });
    })
  );

  // Explicit empty EIP-712 domainName/domainVersion rejected
  const w = new Wallet("0x" + "22".repeat(32));
  await assert.rejects(() =>
    signSetBeneficiaryMeta(w, {
      splitterAddress: "0x000000000000000000000000000000000000dEaD",
      chainId: 1n,
      user: w.address,
      beneficiary: w.address,
      nonce: 0n,
      deadline: 1999999999n,
      domainName: "",
    })
  );

  // New human-readable ABI fragments present
  const iface = new Interface(ADMIN_SPLITTER_ABI);
  assert.ok(iface.getFunction("setSharesMultiMetaBytes"));
  assert.ok(iface.getFunction("setBeneficiaryMetaBytes"));
  assert.ok(iface.getFunction("saveRPSForToken"));
});

test("ftdp-snippet.js v1.6.0 records timestamped compliance opt-in proofs, TCPA E.164 phone hashes, zero-PII revocations & Send-Gate", async () => {
  const snippetPath = path.resolve(__dirname, "..", "ftdp-snippet.js");
  const source = fs.readFileSync(snippetPath, "utf8");
  const captured: Array<{ url: string; body: Record<string, unknown> }> = [];
  const sandbox: Record<string, unknown> = {
    crypto: globalThis.crypto,
    TextEncoder,
    URLSearchParams,
    fetch: async (url: string, init?: { body?: string }) => {
      captured.push({ url, body: JSON.parse(init?.body || "{}") });
      return { ok: true, status: 201, json: async () => ({ saved: true }) };
    },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox);

  const FTDP = sandbox.FTDP as {
    version: string;
    init: (cfg: Record<string, unknown>) => unknown;
    recordOptIn: (opts: Record<string, unknown>) => Promise<Record<string, unknown>>;
    recordRevocation: (opts: Record<string, unknown>) => Promise<Record<string, unknown>>;
    checkSendGate: (opts: Record<string, unknown>) => Promise<Record<string, unknown>>;
    track: (eventName: string) => Promise<{ skipped?: boolean }>;
  };

  assert.equal(FTDP.version, "1.8.0");
  const depId = "0x" + "ef".repeat(32);
  FTDP.init({
    endpoint: "https://node.fairtradedata.org/",
    deploymentId: depId,
    namespace: "saas.example",
    consentFlags: "0",
    compliance: {
      policyVersion: "2026-04",
      jurisdiction: "GDPR",
      defaultListSlug: "newsletter-eu",
    },
  });

  const optIn = await FTDP.recordOptIn({
    email: "  Alice@Example.ORG ",
    name: "Alice Reader",
    purposes: ["product_updates", "marketing_email"],
    evidenceText: "Checked newsletter & product updates consent box",
  });

  const expectedSubject =
    "0x" +
    nodeCrypto.createHash("sha256").update(`${depId}:contact:alice@example.org`).digest("hex");
  assert.equal(optIn.subjectHash, expectedSubject);
  assert.equal(optIn.channel, "email");
  assert.match(String(optIn.consentProofHash), /^0x[0-9a-f]{64}$/);
  assert.match(String(optIn.policyHash), /^0x[0-9a-f]{64}$/);
  assert.ok(!Number.isNaN(Date.parse(String(optIn.consentTimestampIso))));
  assert.equal(captured.length, 1);
  assert.equal(captured[0].url, "https://node.fairtradedata.org/v1/compliance/opt-ins");
  assert.deepEqual(Array.from(captured[0].body.purposes as string[]), ["marketing_email", "product_updates"]);
  assert.equal(captured[0].body.jurisdiction, "GDPR");
  assert.equal(captured[0].body.listSlug, "newsletter-eu");

  // SMS / TCPA E.164 phone hashing
  const smsOptIn = await FTDP.recordOptIn({
    phone: "(415) 555-0199",
    jurisdiction: "TCPA",
    quietHoursTimezone: "America/Los_Angeles",
  });
  const expectedPhoneHash =
    "0x" +
    nodeCrypto.createHash("sha256").update(`${depId}:phone:+14155550199`).digest("hex");
  assert.equal(smsOptIn.subjectHash, expectedPhoneHash);
  assert.equal(smsOptIn.channel, "sms");
  assert.equal(captured[1].body.channel, "sms");
  assert.equal(captured[1].body.quietHoursTimezone, "America/Los_Angeles");

  // Revocation hashes locally and NEVER transmits raw email/phone over the wire
  const rev = await FTDP.recordRevocation({
    email: "Alice@Example.ORG",
    reason: "gdpr_erasure_request",
  });
  assert.equal(rev.subjectHash, expectedSubject);
  assert.equal(rev.revoked, true);
  assert.equal(captured.length, 3);
  assert.equal(captured[2].url, "https://node.fairtradedata.org/v1/compliance/revocations");
  assert.ok(!JSON.stringify(captured[2].body).toLowerCase().includes("alice@example.org"));

  // Phone revocation hashes locally with E.164 normalization and never leaks phone digits
  const phoneRev = await FTDP.recordRevocation({ phone: "415-555-0199", jurisdiction: "TCPA", reason: "reassigned_number" });
  assert.equal(phoneRev.subjectHash, expectedPhoneHash);
  assert.ok(!JSON.stringify(captured[3].body).includes("4155550199"));

  // Send-Gate helper posts hashed identifiers only
  await FTDP.checkSendGate({
    mode: "blacklist",
    purpose: "marketing_sms",
    phone: "+1 415 555 0199",
    recipientHour: 14,
  });
  assert.equal(captured[4].url, "https://node.fairtradedata.org/v1/compliance/check");
  assert.equal(captured[4].body.mode, "blacklist");
  assert.equal(captured[4].body.recipientHour, 14);
  assert.deepEqual(Array.from(captured[4].body.subjectHashes as string[]), [expectedPhoneHash]);
  assert.ok(!JSON.stringify(captured[4].body).includes("4155550199"));

  const blocked = await FTDP.track("page_view");
  assert.equal(blocked.skipped, true);
});

test("Hardening regressions: merkle input validation, Token-2022 reject on admin withdraw, snippet secret/IPv6/username/includeContact/listSlug/alias fixes", async () => {
  const { computeConsentLeaf, SPL_TOKEN_2022_PROGRAM_ID } = await import("../index");

  // 1. ConsentMerkleTree & computeConsentLeaf validate bytes32 uidHash, uint256 flags, and normalize missing 0x prefix
  const u1 = hashUserId("ns", "alice");
  const u1NoPrefix = u1.slice(2);
  const tree = new ConsentMerkleTree([{ uidHash: u1NoPrefix, flags: 3n }]);
  assert.ok(tree.getProof(u1));
  assert.ok(tree.getProof(u1NoPrefix));
  assert.throws(() => computeConsentLeaf("0x1234", 1n), /bytes32/);
  assert.throws(() => computeConsentLeaf(u1, -1n), /uint256/);
  assert.throws(() => computeConsentLeaf(u1, 1n << 256n), /uint256/);

  // 2. buildAdminWithdrawInstruction rejects Token-2022 program ID
  assert.throws(
    () =>
      buildAdminWithdrawInstruction({
        user: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin",
        splitterInfo: "11111111111111111111111111111111",
        payoutMint: SOLANA_MAINNET_USDC_MINT,
        tokenProgramId: SPL_TOKEN_2022_PROGRAM_ID,
      }),
    /Token-2022/
  );

  // 3. Snippet filters: username, new secret prefixes, compressed IPv6, per-sequence % decode, includeContact: false, listSlug on revoke, EU-GDPR alias
  const snippetPath = path.resolve(__dirname, "..", "ftdp-snippet.js");
  const source = fs.readFileSync(snippetPath, "utf8");
  const captured: Array<{ url: string; body: Record<string, unknown> }> = [];
  const sandbox: Record<string, unknown> = {
    crypto: globalThis.crypto,
    TextEncoder,
    URLSearchParams,
    fetch: async (url: string, init?: { body?: string }) => {
      captured.push({ url, body: JSON.parse(init?.body || "{}") });
      return { ok: true, status: 201, json: async () => ({ saved: true }) };
    },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox);
  const FTDP = sandbox.FTDP as {
    _classifyFormFields: (fields: Array<{ name: string; type?: string; value: string }>) => {
      anon: Record<string, string>;
      pii: Record<string, string>;
    };
    _sanitizeText: (s: string, max?: number) => string;
    _extractSafeCookies: (s: string, allow: string[]) => { presentKeys: string[]; values: Record<string, string> };
    init: (cfg: Record<string, unknown>) => unknown;
    recordOptIn: (opts: Record<string, unknown>) => Promise<Record<string, unknown>>;
    recordRevocation: (opts: Record<string, unknown>) => Promise<Record<string, unknown>>;
  };

  const fields = FTDP._classifyFormFields([
    { name: "username", type: "text", value: "alice_handle" },
    { name: "note", type: "text", value: "2001:db8::1" },
    { name: "tok1", type: "text", value: "ftdp_agt_1234567890" },
    { name: "tok2", type: "text", value: "shpat_1234567890abcdef" },
    { name: "tok3", type: "text", value: "whsec_1234567890abcdef" },
    { name: "tok4", type: "text", value: "sk_test_1234567890abcdef" },
    { name: "__proto__", type: "text", value: "bad" },
    { name: "safe", type: "text", value: "hello" },
  ]);
  assert.deepEqual({ ...fields.anon }, { safe: "hello" });
  assert.deepEqual({ ...fields.pii }, {});

  assert.equal(FTDP._sanitizeText("ip ::1 and 2001:db8::1 ok"), "ip [redacted-ip] and [redacted-ip] ok");
  assert.equal(FTDP._sanitizeText("time 12:30:45 stays"), "time 12:30:45 stays");
  assert.equal(FTDP._sanitizeText("key ftdp_sync_1234567890 rk_live_1234567890ab pk_test_1234567890ab"), "key [redacted-secret] [redacted-secret] [redacted-secret]");
  const badPctCookie = FTDP._extractSafeCookies("pref=100%%2540bob%2540example.com; ok=1", ["pref", "ok"]);
  assert.equal(badPctCookie.values.pref, undefined);
  assert.equal(badPctCookie.values.ok, "1");

  FTDP.init({ endpoint: "https://node.fairtradedata.org", deploymentId: "0x" + "11".repeat(32), consentFlags: "0" });
  await FTDP.recordOptIn({ email: "alice@example.com", name: "Alice", includeContact: false, jurisdiction: "EU-GDPR" });
  assert.equal(captured[0].body.contactPayload, undefined);
  assert.equal(captured[0].body.jurisdiction, "GDPR");

  await FTDP.recordRevocation({ email: "alice@example.com", listSlug: "eu-news" });
  assert.equal(captured[1].body.listSlug, "eu-news");
  assert.ok(!JSON.stringify(captured[1].body).includes("alice@example.com"));
});

test("Snippet FTDP.hasConsent & FTDP.onConsent(8, fn) gate ad pixels strictly behind AD_PERSONALIZATION bit", async () => {
  const snippetPath = path.resolve(__dirname, "..", "ftdp-snippet.js");
  const source = fs.readFileSync(snippetPath, "utf8");
  const dispatchedEvents: Array<{ type: string; detail?: unknown }> = [];
  const sandbox: Record<string, unknown> = {
    crypto: globalThis.crypto,
    TextEncoder,
    URLSearchParams,
    CustomEvent: class MockCustomEvent {
      type: string;
      detail: unknown;
      constructor(type: string, init?: { detail?: unknown }) {
        this.type = type;
        this.detail = init?.detail;
      }
    },
    dispatchEvent: (ev: { type: string; detail?: unknown }) => {
      dispatchedEvents.push({ type: ev.type, detail: ev.detail });
      return true;
    },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox);

  const FTDP = sandbox.FTDP as {
    init: (cfg: Record<string, unknown>) => unknown;
    setConsent: (flags: string | number) => unknown;
    hasConsent: (mask?: string | number) => boolean;
    onConsent: (
      mask: string | number,
      cb: (info: { consentFlags: string; requiredMask: string }) => void,
      opts?: { onRevoke?: (info: { consentFlags: string; requiredMask: string }) => void; repeat?: boolean }
    ) => () => void;
    recordRevocation: (opts: Record<string, unknown>) => Promise<unknown>;
  };

  FTDP.init({ endpoint: "https://node.fairtradedata.org", deploymentId: "0x" + "22".repeat(32), consentFlags: "0" });
  assert.equal(FTDP.hasConsent(), false);
  assert.equal(FTDP.hasConsent(8), false);

  let adFired = 0;
  let adRevoked = 0;
  let repeatFired = 0;
  let throwingFired = 0;
  const unsubAd = FTDP.onConsent(
    8,
    () => {
      adFired += 1;
    },
    {
      onRevoke: () => {
        adRevoked += 1;
      },
    }
  );
  FTDP.onConsent(8, () => {
    throwingFired += 1;
    throw new Error("pixel failed");
  });
  FTDP.onConsent(
    1 | 8,
    () => {
      repeatFired += 1;
    },
    { repeat: true }
  );
  const unsubEarly = FTDP.onConsent(8, () => {
    throw new Error("should never fire after unsubscribe");
  });
  unsubEarly();

  // Analytics + Data Union (1 | 2 = 3) must NOT fire bit-8 ad pixel listeners
  FTDP.setConsent("3");
  assert.equal(FTDP.hasConsent(), true);
  assert.equal(FTDP.hasConsent(1), true);
  assert.equal(FTDP.hasConsent(8), false);
  assert.equal(adFired, 0);
  assert.equal(repeatFired, 0);

  // Grant bit 8 (1 | 2 | 8 = 11) -> fires once, throwing listener is isolated
  FTDP.setConsent("11");
  assert.equal(FTDP.hasConsent(8), true);
  assert.equal(FTDP.hasConsent(1 | 8), true);
  assert.equal(adFired, 1);
  assert.equal(throwingFired, 1);
  assert.equal(repeatFired, 1);

  // Calling setConsent("11") again does not double-fire
  FTDP.setConsent("11");
  assert.equal(adFired, 1);
  assert.equal(repeatFired, 1);

  // Full revocation triggers onRevoke and clears consent
  await FTDP.recordRevocation({ email: "bob@example.com" });
  assert.equal(FTDP.hasConsent(8), false);
  assert.equal(adRevoked, 1);

  // Re-granting fires repeat listener but NOT default one-shot pixel listener
  FTDP.setConsent("9");
  assert.equal(adFired, 1);
  assert.equal(repeatFired, 2);

  unsubAd();
  // Late registration when already granted fires immediately
  let immediateFired = false;
  FTDP.onConsent(8, () => {
    immediateFired = true;
  });
  assert.equal(immediateFired, true);
  assert.ok(dispatchedEvents.some((e) => e.type === "ftdp:consent-change"));
});

test("ftdp-snippet.js auto-mirrors zero-PII GA4/dataLayer ecommerce funnel events, hashes order IDs, and deduplicates explicit calls", async () => {
  const snippetPath = path.resolve(__dirname, "..", "ftdp-snippet.js");
  const source = fs.readFileSync(snippetPath, "utf8");
  const posted: Array<{ url: string; body: Record<string, unknown> }> = [];
  const dataLayer: unknown[] = [];
  const mockGtag = (...args: unknown[]) => {
    dataLayer.push(args);
  };
  const listeners = new Map<string, Array<(ev: unknown) => void>>();
  const sandbox: Record<string, unknown> = {
    crypto: nodeCrypto.webcrypto,
    TextEncoder,
    URL,
    URLSearchParams,
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    location: { href: "https://unstoppablecode.com/shop/", hostname: "unstoppablecode.com", pathname: "/shop/", search: "", origin: "https://unstoppablecode.com" },
    document: {
      title: "Shop — Unstoppable Code",
      referrer: "",
      cookie: "",
      visibilityState: "visible",
      documentElement: { scrollHeight: 1200 },
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: (type: string, fn: (ev: unknown) => void) => {
        const list = listeners.get(type) || [];
        list.push(fn);
        listeners.set(type, list);
      },
    },
    history: { pushState: () => {}, replaceState: () => {} },
    innerWidth: 1280,
    innerHeight: 800,
    scrollY: 0,
    dataLayer,
    gtag: mockGtag,
    addEventListener: () => {},
    fetch: async (url: string, init?: { body?: string }) => {
      posted.push({ url, body: init?.body ? JSON.parse(init.body) : {} });
      return { ok: true, status: 201, json: async () => ({ accepted: true }) };
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox);

  const FTDP = sandbox.FTDP as {
    init: (cfg: Record<string, unknown>) => unknown;
    trackEcommerce: (eventName: string, payload?: Record<string, unknown>) => Promise<unknown>;
    track: (eventName: string, payload?: Record<string, unknown>) => Promise<unknown>;
  };
  FTDP.init({
    endpoint: "https://ftdp-node-production.up.railway.app",
    deploymentId: "0x" + "aa".repeat(32),
    namespace: "unstoppablecode.com",
    consentFlags: "11",
    autoCapture: { pageViews: false, clicks: false, scrollDepth: false, forms: false, cookies: false, ecommerce: true },
  });

  // 1. GA4 gtag view_item auto-mirrors cleanly
  (sandbox.gtag as (...a: unknown[]) => void)("event", "view_item", {
    currency: "USD",
    value: 69,
    items: [{ item_id: "uc-tee", item_name: "Vintage Tee", item_category: "apparel", price: 69, quantity: 1 }],
  });

  // 2. Duplicate explicit FTDP.trackEcommerce for the same event is deduped
  const dupRes = (await FTDP.trackEcommerce("view_item", {
    currency: "USD",
    value: 69,
    items: [{ item_id: "uc-tee", item_name: "Vintage Tee", item_category: "apparel", price: 69, quantity: 1 }],
  })) as { skipped?: boolean; reason?: string };
  assert.equal(dupRes.skipped, true);
  assert.equal(dupRes.reason, "duplicate_commerce_event");

  // 3. GTM dataLayer object push for add_to_cart auto-mirrors
  (sandbox.dataLayer as unknown[]).push({
    event: "add_to_cart",
    ecommerce: {
      currency: "USD",
      value: 138,
      coupon: "SECRET20",
      items: [{ item_id: "uc-tee", item_name: "Vintage Tee", item_variant: "L", price: 69, quantity: 2 }],
    },
  });

  // 4. Purchase strips ALL PII (_suppressEmail, email, printful_order_id, raw transaction_id) and hashes orderHash
  (sandbox.gtag as (...a: unknown[]) => void)("event", "purchase", {
    transaction_id: "ORD-987654",
    printful_order_id: "PF-123456",
    _suppressEmail: "buyer@example.com",
    email: "buyer@example.com",
    shipping_address: "123 Secret St",
    currency: "USD",
    value: 74,
    shipping: 5,
    payment_type: "card_stripe",
    items: [{ item_id: "uc-tee", item_name: "Vintage Tee", price: 69, quantity: 1 }],
  });

  // 5. Explicit FTDP.track('begin_checkout', ...) routes through zero-PII commerce sanitizer
  await FTDP.track("begin_checkout", {
    currency: "USD",
    value: 69,
    payment_tab: "usdc",
    email: "must-be-dropped@example.com",
    items: [{ item_id: "ebook-1", item_name: "Infinite Greed", price: 69, quantity: 1 }],
  });

  await new Promise((r) => setTimeout(r, 40));

  const anons = posted.map((p) => p.body.anon as Record<string, unknown>);
  assert.equal(anons.length, 4, `Expected 4 unique commerce events, got ${anons.length}: ${JSON.stringify(anons.map((a) => a.event))}`);
  assert.deepEqual(
    anons.map((a) => a.event).sort(),
    ["add_to_cart", "begin_checkout", "purchase", "view_item"]
  );

  const addEvt = anons.find((a) => a.event === "add_to_cart")!;
  assert.equal(addEvt.funnel, "ecommerce");
  assert.equal(addEvt.item_count, 2);
  assert.equal(addEvt.coupon_applied, true);
  assert.equal(addEvt.coupon, undefined);

  const buyEvt = anons.find((a) => a.event === "purchase")!;
  assert.equal(buyEvt.value, 74);
  assert.equal(buyEvt.shipping, 5);
  assert.equal(buyEvt.payment_type, "card_stripe");
  assert.match(String(buyEvt.orderHash || ""), /^ord_[0-9a-f]{16}$/);
  const buyJson = JSON.stringify(buyEvt);
  assert.equal(buyJson.includes("buyer@example.com"), false);
  assert.equal(buyJson.includes("ORD-987654"), false);
  assert.equal(buyJson.includes("PF-123456"), false);
  assert.equal(buyJson.includes("123 Secret St"), false);

  const chkEvt = anons.find((a) => a.event === "begin_checkout")!;
  assert.equal(chkEvt.payment_type, "usdc");
  assert.equal(JSON.stringify(chkEvt).includes("must-be-dropped@example.com"), false);

  // 6. Disabling autoCapture.ecommerce stops mirroring new gtag pushes
  const countBeforeDisable = posted.length;
  FTDP.init({
    endpoint: "https://ftdp-node-production.up.railway.app",
    deploymentId: "0x" + "aa".repeat(32),
    namespace: "unstoppablecode.com",
    consentFlags: "11",
    autoCapture: { ecommerce: false },
  });
  (sandbox.gtag as (...a: unknown[]) => void)("event", "view_cart", { currency: "USD", value: 69 });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(posted.length, countBeforeDisable);
});

test("ftdp-snippet.js v1.8.0 captures video/audio milestones, zero-content copy_code, downloads, shares, rage clicks, exit_intent, sessionDepth & numeric web_vitals", async () => {
  const snippetPath = path.resolve(__dirname, "..", "ftdp-snippet.js");
  const source = fs.readFileSync(snippetPath, "utf8");
  const posted: Array<Record<string, unknown>> = [];
  const docListeners = new Map<string, Array<(ev: unknown) => void>>();
  const winListeners = new Map<string, Array<(ev: unknown) => void>>();
  const addTo = (map: Map<string, Array<(ev: unknown) => void>>, name: string, fn: (ev: unknown) => void) => {
    const arr = map.get(name) || [];
    arr.push(fn);
    map.set(name, arr);
  };
  const fire = (map: Map<string, Array<(ev: unknown) => void>>, name: string, ev: unknown) => {
    for (const fn of map.get(name) || []) fn(ev);
  };

  class MockPerfObserver {
    private cb: (list: { getEntries: () => unknown[] }) => void;
    constructor(cb: (list: { getEntries: () => unknown[] }) => void) {
      this.cb = cb;
    }
    observe(opts: { type: string }) {
      if (opts.type === "largest-contentful-paint") this.cb({ getEntries: () => [{ startTime: 1234.6 }] });
      if (opts.type === "layout-shift") this.cb({ getEntries: () => [{ value: 0.042, hadRecentInput: false }] });
      if (opts.type === "event") this.cb({ getEntries: () => [{ duration: 64 }] });
    }
  }

  const sandbox: Record<string, unknown> = {
    crypto: nodeCrypto.webcrypto,
    TextEncoder,
    URL,
    URLSearchParams,
    WeakMap,
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    PerformanceObserver: MockPerfObserver,
    location: { href: "https://example.com/guide/", hostname: "example.com", pathname: "/guide/", search: "", origin: "https://example.com" },
    navigator: { language: "en-US" },
    document: {
      title: "FTDP v1.8.0 Guide",
      referrer: "",
      cookie: "",
      visibilityState: "visible",
      documentElement: { scrollHeight: 2000 },
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: (name: string, fn: (ev: unknown) => void) => addTo(docListeners, name, fn),
    },
    window: null,
    addEventListener: (name: string, fn: (ev: unknown) => void) => addTo(winListeners, name, fn),
    getSelection: () => ({ toString: () => "SUPER_SECRET_CLIPBOARD_TEXT" }),
    fetch: async (_url: string, init: { body?: string }) => {
      if (init?.body) posted.push(JSON.parse(init.body));
      return { ok: true, status: 201, json: async () => ({ accepted: true }) };
    },
  };
  sandbox.window = sandbox;
  vm.runInNewContext(source, sandbox);

  const FTDP = sandbox.FTDP as { version: string; init: (cfg: Record<string, unknown>) => void };
  assert.equal(FTDP.version, "1.8.0");
  FTDP.init({
    endpoint: "https://ftdp-node-production.up.railway.app",
    deploymentId: "0x" + "bb".repeat(32),
    consentFlags: "3",
    autoCapture: {
      pageViews: true,
      clicks: true,
      scrollDepth: false,
      forms: false,
      cookies: false,
      media: true,
      microConversions: true,
      webVitals: true,
    },
  });

  // Video lifecycle (play -> 25/50/75 -> ended)
  const videoEl = { tagName: "VIDEO", muted: false, duration: 100, currentTime: 0 };
  fire(docListeners, "play", { target: videoEl });
  videoEl.currentTime = 55;
  fire(docListeners, "timeupdate", { target: videoEl });
  fire(docListeners, "ended", { target: videoEl });

  // Zero-content copy_code
  fire(docListeners, "copy", {
    target: { closest: (sel: string) => (sel.includes("code") ? {} : null) },
  });

  // Micro-conversion: share + download + 3-click rage click on same button
  const btn = {
    tagName: "A",
    id: "dl-btn",
    textContent: "Download PDF",
    closest: () => btn,
    hasAttribute: (attr: string) => attr === "download",
    getAttribute: (attr: string) => {
      if (attr === "href") return "/assets/guide.pdf?token=secret";
      if (attr === "data-ftdp-share") return "x";
      return null;
    },
  };
  fire(docListeners, "click", { target: btn });
  fire(docListeners, "click", { target: btn });
  fire(docListeners, "click", { target: btn });

  // Desktop exit-intent + JS error + web_vitals flush
  fire(docListeners, "mouseleave", { clientY: 0 });
  fire(winListeners, "error", { message: "sensitive error detail" });
  fire(winListeners, "pagehide", {});

  await new Promise((r) => setTimeout(r, 40));

  const events = posted.map((p) => (p.anon as Record<string, unknown>).event);
  assert.ok(events.includes("page_view"));
  assert.ok(events.includes("video_start"));
  assert.ok(events.includes("video_progress"));
  assert.ok(events.includes("video_complete"));
  assert.ok(events.includes("copy_code"));
  assert.ok(events.includes("social_share"));
  assert.ok(events.includes("download_click"));
  assert.ok(events.includes("rage_click"));
  assert.ok(events.includes("exit_intent"));
  assert.ok(events.includes("web_vitals"));

  const pv = posted.find((p) => (p.anon as Record<string, unknown>).event === "page_view")!.anon as Record<string, unknown>;
  assert.equal(pv.sessionDepth, 1);

  const rawAll = JSON.stringify(posted);
  assert.equal(rawAll.includes("SUPER_SECRET_CLIPBOARD_TEXT"), false, "Copied text must never leave browser");
  assert.equal(rawAll.includes("sensitive error detail"), false, "Error messages/stacks must never leave browser");
  assert.equal(rawAll.includes("token=secret"), false, "Query strings must be stripped");

  const vitals = posted.find((p) => (p.anon as Record<string, unknown>).event === "web_vitals")!.anon as Record<string, unknown>;
  assert.equal(vitals.lcpMs, 1235);
  assert.equal(vitals.cls, 0.042);
  assert.equal(vitals.inpMs, 64);
  assert.equal(vitals.jsErrorCount, 1);
});

test("Dec 30 audit regressions: opt-in defaults, declarative forms when forms:false, exit_intent live read seconds, orderHash fallback, and Merkle fromPrebuilt normalization", async () => {
  // 1. ConsentMerkleTree.fromPrebuilt normalizes uppercase/unprefixed uidHash
  const u1 = hashUserId("ns", "charlie");
  const baseTree = new ConsentMerkleTree([{ uidHash: u1, flags: 5n }]);
  const rebuilt = ConsentMerkleTree.fromPrebuilt({
    entries: [{ uidHash: u1.slice(2).toUpperCase(), flags: 5n }],
    leaves: baseTree.leaves,
    layers: baseTree.layers,
    root: baseTree.root,
  });
  const proof = rebuilt.getProof(u1);
  assert.ok(proof);
  assert.equal(ConsentMerkleTree.verify(proof!.proof, rebuilt.root, u1, 5n), true);

  // 2. Snippet defaults ecommerce/media/microConversions/webVitals to false when omitted
  const snippetPath = path.resolve(__dirname, "..", "ftdp-snippet.js");
  const source = fs.readFileSync(snippetPath, "utf8");
  const posted: Array<{ url: string; body: Record<string, unknown> }> = [];
  const docListeners = new Map<string, Array<(ev: unknown) => void>>();
  const dataLayer: unknown[] = [];
  const rawGtag = (...args: unknown[]) => {
    dataLayer.push(args);
  };
  const sandbox: Record<string, unknown> = {
    crypto: nodeCrypto.webcrypto,
    TextEncoder,
    URL,
    URLSearchParams,
    console: { warn: () => {}, log: () => {}, error: () => {} },
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    location: { href: "https://example.com/", hostname: "example.com", pathname: "/", search: "", origin: "https://example.com" },
    document: {
      title: "Privacy First",
      referrer: "",
      cookie: "",
      visibilityState: "visible",
      documentElement: { scrollHeight: 1000 },
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: (name: string, fn: (ev: unknown) => void) => {
        const arr = docListeners.get(name) || [];
        arr.push(fn);
        docListeners.set(name, arr);
      },
    },
    addEventListener: () => {},
    getSelection: () => ({ toString: () => "copied" }),
    dataLayer,
    gtag: rawGtag,
    fetch: async (url: string, init?: { body?: string }) => {
      posted.push({ url, body: init?.body ? JSON.parse(init.body) : {} });
      return { ok: true, status: 201, json: async () => ({ accepted: true }) };
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox);

  const FTDP = sandbox.FTDP as {
    init: (cfg: Record<string, unknown>) => unknown;
    attachEcommerceAutoCapture: () => void;
    trackEcommerce: (name: string, payload?: Record<string, unknown>) => Promise<unknown>;
  };
  FTDP.init({
    endpoint: "https://ftdp-node-production.up.railway.app",
    deploymentId: "0x" + "cc".repeat(32),
    consentFlags: "3",
    userId: "existing-user-id",
    autoCapture: { pageViews: false, forms: false, clicks: false, scrollDepth: false, cookies: false },
  });
  assert.equal(sandbox.gtag, rawGtag, "gtag must not be wrapped unless autoCapture.ecommerce is opted in");
  assert.equal(
    (docListeners.get("play") || []).length,
    0,
    "media listeners must not attach unless autoCapture.media is opted in"
  );
  assert.equal(
    (docListeners.get("copy") || []).length,
    0,
    "microConversions listeners must not attach unless opted in"
  );

  // 3. Declarative compliance form works with forms:false AND ignores empty email even if userId is set
  const submitHandlers = docListeners.get("submit") || [];
  assert.equal(submitHandlers.length, 1);
  const makeForm = (emailVal: string) => ({
    hasAttribute: (attr: string) => attr === "data-ftdp-compliance-list",
    getAttribute: (attr: string) => (attr === "data-ftdp-compliance-list" ? "newsletter" : null),
    querySelector: (sel: string) => (sel === "[data-ftdp-consent-checkbox]" ? { checked: true } : null),
    elements: [{ type: "email", name: "email", value: emailVal, hasAttribute: () => false }],
  });
  for (const fn of submitHandlers) fn({ target: makeForm("") });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(posted.length, 0, "Empty email must not trigger declarative recordOptIn via userId");

  for (const fn of submitHandlers) fn({ target: makeForm("optin@example.com") });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(posted.length, 1);
  assert.equal(posted[0].url, "https://ftdp-node-production.up.railway.app/v1/compliance/opt-ins");

  // 4. WebCrypto failure marks orderHashUnavailable instead of silently omitting orderHash
  const warnMsgs: string[] = [];
  sandbox.console = { warn: (m: string) => warnMsgs.push(String(m)) };
  sandbox.crypto = {
    subtle: {
      digest: async (alg: string, data: ArrayBuffer | ArrayBufferView) => {
        const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        const text = new TextDecoder().decode(bytes);
        if (text.startsWith("ftdp:order:")) throw new Error("crypto disabled");
        return nodeCrypto.webcrypto.subtle.digest(alg, data);
      },
    },
    getRandomValues: (arr: Uint8Array) => nodeCrypto.webcrypto.getRandomValues(arr),
  };
  await FTDP.trackEcommerce("purchase", { transaction_id: "ORD-FAIL-1", currency: "USD", value: 42 });
  assert.equal(warnMsgs.length, 1);
  const buyAnon = posted[1].body.anon as Record<string, unknown>;
  assert.equal(buyAnon.orderHashUnavailable, true);
  assert.equal(JSON.stringify(buyAnon).includes("ORD-FAIL-1"), false);

  // 5. exit_intent uses live active read seconds (not stale state.activeReadMs)
  const docListeners2 = new Map<string, Array<(ev: unknown) => void>>();
  const posted2: Array<Record<string, unknown>> = [];
  const origNow = Date.now;
  let fakeNow = 1_700_000_000_000;
  Date.now = () => fakeNow;
  try {
    const sb2: Record<string, unknown> = {
      crypto: nodeCrypto.webcrypto,
      Date,
      TextEncoder,
      URL,
      URLSearchParams,
      console,
      setTimeout,
      clearTimeout,
      setInterval: () => 1,
      clearInterval: () => {},
      location: { href: "https://example.com/read", hostname: "example.com", pathname: "/read", search: "", origin: "https://example.com" },
      document: {
        title: "Read",
        referrer: "",
        cookie: "",
        visibilityState: "visible",
        documentElement: { scrollHeight: 2000 },
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener: (name: string, fn: (ev: unknown) => void) => {
          const arr = docListeners2.get(name) || [];
          arr.push(fn);
          docListeners2.set(name, arr);
        },
      },
      addEventListener: () => {},
      fetch: async (_url: string, init?: { body?: string }) => {
        posted2.push(init?.body ? JSON.parse(init.body) : {});
        return { ok: true, status: 201, json: async () => ({ accepted: true }) };
      },
    };
    sb2.window = sb2;
    sb2.globalThis = sb2;
    vm.runInNewContext(source, sb2);
    (sb2.FTDP as { init: (cfg: Record<string, unknown>) => void }).init({
      endpoint: "https://ftdp-node-production.up.railway.app",
      deploymentId: "0x" + "dd".repeat(32),
      consentFlags: "3",
      autoCapture: { pageViews: false, scrollDepth: true, microConversions: true, forms: false, clicks: false, cookies: false },
    });
    fakeNow += 12_000;
    for (const fn of docListeners2.get("mouseleave") || []) fn({ clientY: 0 });
    await new Promise((r) => setTimeout(r, 20));
    const exitEvt = posted2.find((p) => (p.anon as Record<string, unknown>).event === "exit_intent")!.anon as Record<string, unknown>;
    assert.equal(exitEvt.activeReadSeconds, 12);
  } finally {
    Date.now = origNow;
  }

  // 6. Late-loaded gtag hooks cleanly when attachEcommerceAutoCapture() is called
  const sb3: Record<string, unknown> = {
    crypto: nodeCrypto.webcrypto,
    TextEncoder,
    URL,
    URLSearchParams,
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    location: { href: "https://example.com/shop", hostname: "example.com", pathname: "/shop", search: "", origin: "https://example.com" },
    document: {
      title: "Shop",
      referrer: "",
      cookie: "",
      visibilityState: "visible",
      documentElement: { scrollHeight: 1000 },
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
    },
    addEventListener: () => {},
    fetch: async () => ({ ok: true, status: 201, json: async () => ({ accepted: true }) }),
  };
  sb3.window = sb3;
  sb3.globalThis = sb3;
  vm.runInNewContext(source, sb3);
  const f3 = sb3.FTDP as { init: (cfg: Record<string, unknown>) => void; attachEcommerceAutoCapture: () => void };
  f3.init({
    endpoint: "https://ftdp-node-production.up.railway.app",
    deploymentId: "0x" + "ee".repeat(32),
    consentFlags: "3",
    autoCapture: { ecommerce: true },
  });
  const lateGtag = () => {};
  sb3.gtag = lateGtag;
  f3.attachEcommerceAutoCapture();
  assert.notEqual(sb3.gtag, lateGtag, "Late-loaded gtag should be wrapped after attachEcommerceAutoCapture()");
});
