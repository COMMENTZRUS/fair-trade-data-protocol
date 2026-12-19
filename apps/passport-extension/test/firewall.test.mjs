import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildZeroPiiPassportSignal,
  classifyCoarseTopic,
  detectPayoutRail,
  evaluateUrlFirewall,
  sanitizeLocalVisitMeta,
} from "../src/firewall.js";
import {
  computeRisc0ReceiptClaimWebCrypto,
  computeWitnessBundleDigest,
  verifyWitnessBundle,
} from "../src/lightNode.js";
import {
  attachSessionEngagement,
  filterLocalSessions,
  findLookingBackSession,
  formatSessionMarkdown,
  selectSessionsForChat,
  upsertLocalSessionEntry,
} from "../src/sessionStore.js";
import {
  classifyButtonClickIntent,
  classifyScrollMilestone,
  classifyVideoMilestone,
  isForbiddenInputElement,
  normalizeContentIntentEvent,
} from "../src/engagement.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extRoot = path.resolve(__dirname, "..");

test("Manifest V3 declares minimal permissions and Chrome/Firefox compatibility", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(extRoot, "manifest.json"), "utf8"));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.name, "Living History App");
  assert.ok(!manifest.permissions.includes("cookies"), "Extension must NEVER request cookies permission");
  assert.ok(!manifest.permissions.includes("history"), "Extension must NEVER request browsing history permission");
  assert.ok(!manifest.permissions.includes("<all_urls>"), "Extension must NEVER request <all_urls> permission");
  assert.ok(manifest.browser_specific_settings?.gecko?.id, "Firefox Gecko manifest ID must be present");
  for (const size of ["16", "48", "128"]) {
    assert.ok(fs.existsSync(path.join(extRoot, manifest.icons[size])), `Icon ${size}px must exist`);
  }
});

test("Local PII Firewall auto-blocks banking, medical, webmail, auth, gov, crypto, private IPs, and incognito", () => {
  const blockedUrls = [
    ["https://secure.chase.com/web/auth/dashboard", "Banking & Brokerage"],
    ["https://mychart.clevelandclinic.org/appointments", "Medical & Healthcare"],
    ["https://mail.google.com/mail/u/0/#inbox", "Email & Private Messaging"],
    ["https://login.microsoftonline.com/oauth2/authorize", "Auth, SSO & Password Managers"],
    ["https://pro.coinbase.com/trade/SOL-USDC", "Crypto Wallets & Exchanges"],
    ["https://www.irs.gov/refunds", "Government & Legal"],
    ["https://docs.google.com/document/d/12345", "Private Cloud Docs & Storage"],
    ["https://shop.example.com/checkout/payment?card=4242", "Sensitive Page Route"],
    ["https://news.example.com/account/settings", "Sensitive Page Route"],
    ["http://localhost:3000/dashboard", "Local / Intranet"],
    ["http://192.168.1.1/admin", "Local / Intranet"],
    ["chrome://extensions/", "Browser Internal"],
  ];

  for (const [url, expectedCategory] of blockedUrls) {
    const verdict = evaluateUrlFirewall(url);
    assert.equal(verdict.allowed, false, `Expected ${url} to be blocked`);
    assert.equal(verdict.category, expectedCategory, `Category mismatch for ${url}`);
  }

  // Incognito is always blocked even on public news/shopping pages
  const incognitoVerdict = evaluateUrlFirewall("https://www.runnersworld.com/gear/running-shoes", {
    incognito: true,
  });
  assert.equal(incognitoVerdict.allowed, false);
  assert.equal(incognitoVerdict.category, "Private Window");

  // User custom domain blocklist blocks apex + subdomains
  const customVerdict = evaluateUrlFirewall("https://wiki.internal-corp.org/projects", {
    customBlockedDomains: ["internal-corp.org"],
  });
  assert.equal(customVerdict.allowed, false);
  assert.equal(customVerdict.category, "Your Blocklist");
});

test("Coarse topic classifier strips query strings/PII and emits ONLY zero-PII topic buckets", () => {
  const solWallet = "3qNSXHbYWiqpG45e4wd9MR8nSp583iSbhrq78vWRh2Mi";
  assert.equal(detectPayoutRail(solWallet), "solana-usdc");
  assert.equal(detectPayoutRail("0x1111111111111111111111111111111111111111"), "ethereum-usdc");

  const running = buildZeroPiiPassportSignal({
    rawUrl: "https://www.runnersworld.com/gear/best-running-shoes-2026?email=alice@example.com&session=abc123",
    rawTitle: "Best Running Shoes for Marathon Training — alice@example.com",
    dwellSeconds: 75,
    payoutWallet: solWallet,
    region: "us",
  });

  assert.equal(running.emit, true);
  assert.equal(running.hadQueryParamsStripped, true);
  assert.equal(running.payload.topic, "running-shoes");
  assert.equal(running.payload.dwellBucket, "30-120s");
  assert.equal(running.payload.engagementBucket, "deep_research");
  assert.equal(running.payload.consentGranted, true);
  assert.equal(running.payload.piiFields, 0);
  assert.equal(running.payload.region, "US");

  // Outbound JSON MUST contain zero URL, hostname, page title, email, or query string!
  const serialized = JSON.stringify(running.payload);
  assert.ok(!serialized.includes("runnersworld"), "Hostname must never appear in outbound payload");
  assert.ok(!serialized.includes("alice@example.com"), "Email must never appear in outbound payload");
  assert.ok(!serialized.includes("session="), "Query params must never appear in outbound payload");
  assert.ok(!serialized.includes("http"), "Raw URL must never appear in outbound payload");

  const energy = buildZeroPiiPassportSignal({
    rawUrl: "https://cleantechnica.com/2026/solar-panels-and-grid-battery-storage/",
    rawTitle: "Solar Panels and Clean Energy Grid Storage Breakthrough",
    dwellSeconds: 140,
    payoutWallet: solWallet,
  });
  assert.equal(energy.emit, true);
  assert.equal(energy.payload.topic, "clean-energy");
  assert.equal(energy.payload.dwellBucket, "120s+");

  assert.equal(classifyCoarseTopic("techcrunch.com", "/ai-agents-mcp", "Open Source LLM Agents"), "artificial-intelligence");
});

test("Browser Light Verification Node independently verifies RISC Zero ReceiptClaims, zero-PII witness bundles, and detects tampering", async () => {
  const pinnedImageId = "0x" + "12".repeat(32);
  const journalDigest = "0x" + "34".repeat(32);
  const claim = await computeRisc0ReceiptClaimWebCrypto(pinnedImageId, journalDigest);

  const sampleUnions = [
    {
      unionId: "du_ai_training_verified",
      name: "Verified AI Training & RAG Data Union",
      schemaHash: "0x" + "aa".repeat(32),
      piiFields: 0,
      zeroPiiGuaranteed: true,
      signalCount: 42,
      consentRoot: "0x" + "bb".repeat(32),
      latestReceiptId: "rcpt_123",
      latestJournalDigest: journalDigest,
      zkClaim: {
        spec: "risc0.ReceiptClaim/v1.2",
        imageId: pinnedImageId,
        journalDigest,
        outputDigest: claim.outputDigest,
        claimDigest: claim.claimDigest,
        proofMode: "risc0-groth16-verified",
        groth16Verified: true,
      },
    },
  ];
  const digest = await computeWitnessBundleDigest(sampleUnions);
  const valid = await verifyWitnessBundle({
    bundleVersion: "FTDP_LIGHT_WITNESS_V1",
    pinnedImageId,
    unions: sampleUnions,
    networkDigest: digest,
  });
  assert.equal(valid.valid, true);
  assert.equal(valid.unionsVerified, 1);
  assert.equal(valid.risc0ClaimsVerified, true);
  assert.equal(valid.groth16VerifiedCount, 1);
  assert.equal(valid.verifiedNetworkDigest, digest);

  // Tampered RISC Zero claimDigest must fail closed
  const badClaimUnions = [
    { ...sampleUnions[0], zkClaim: { ...sampleUnions[0].zkClaim, claimDigest: "0x" + "ee".repeat(32) } },
  ];
  const badClaim = await verifyWitnessBundle({
    bundleVersion: "FTDP_LIGHT_WITNESS_V1",
    pinnedImageId,
    unions: badClaimUnions,
    networkDigest: await computeWitnessBundleDigest(badClaimUnions),
  });
  assert.equal(badClaim.valid, false);
  assert.match(badClaim.reason, /ReceiptClaim digest mismatch/i);

  // Tampered digest must fail closed
  const tampered = await verifyWitnessBundle({
    bundleVersion: "FTDP_LIGHT_WITNESS_V1",
    pinnedImageId,
    unions: sampleUnions,
    networkDigest: "0x" + "ff".repeat(32),
  });
  assert.equal(tampered.valid, false);
  assert.match(tampered.reason, /mismatch/i);

  // Non-zero piiFields must fail closed
  const leaky = await verifyWitnessBundle({
    bundleVersion: "FTDP_LIGHT_WITNESS_V1",
    pinnedImageId,
    unions: [{ ...sampleUnions[0], piiFields: 1 }],
    networkDigest: digest,
  });
  assert.equal(leaky.valid, false);
  assert.match(leaky.reason, /Zero-PII/i);
});

test("Swash-style rich intent detectors (E-Commerce, Search, Video) work wallet-free in Pure B2B mode with 0 bytes raw URL/query PII", () => {
  const nodeId = "node_a1b2c3d4e5f60718293a4b5c";

  // 1. E-Commerce product research (Amazon) -> strips ASIN/URL/query from outbound signal, keeps cleanUrl for private vault
  const ecom = buildZeroPiiPassportSignal({
    rawUrl: "https://www.amazon.com/dp/B09TRAIL99/hoka-running-shoes?ref=sr_1_2&email=bob@test.com",
    rawTitle: "Hoka Speedgoat Trail Running Shoes Review",
    dwellSeconds: 75,
    nodeId,
  });
  assert.equal(ecom.emit, true);
  assert.equal(ecom.intentChannel, "ecommerce");
  assert.equal(ecom.intentStage, "product-research");
  assert.equal(ecom.payload.topic, "running-shoes");
  assert.equal(ecom.payload.nodeId, nodeId);
  assert.equal(ecom.payload.payoutWallet, undefined);
  assert.equal(ecom.payload.piiFields, 0);
  assert.equal(ecom.cleanUrl, "https://www.amazon.com/dp/b09trail99/hoka-running-shoes");
  assert.ok(!JSON.stringify(ecom.payload).includes("amazon.com"));
  assert.ok(!JSON.stringify(ecom.payload).includes("bob@test.com"));

  // 2. Search-Topic detector (Google) -> classifies commercial comparison in memory, discards raw ?q=
  const search = buildZeroPiiPassportSignal({
    rawUrl: "https://www.google.com/search?q=best+solar+battery+storage+vs+tesla+powerwall&client=chrome",
    rawTitle: "best solar battery storage vs tesla powerwall - Google Search",
    dwellSeconds: 40,
    nodeId,
  });
  assert.equal(search.emit, true);
  assert.equal(search.intentChannel, "search");
  assert.equal(search.intentStage, "commercial-comparison");
  assert.equal(search.payload.topic, "clean-energy");
  assert.ok(!JSON.stringify(search.payload).includes("powerwall"));
  assert.ok(!JSON.stringify(search.payload).includes("google.com"));

  // 3. Video-Topic detector (YouTube) -> detects educational tutorial, strips video ID ?v=
  const video = buildZeroPiiPassportSignal({
    rawUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL12345",
    rawTitle: "RISC Zero zkVM Rust Tutorial & AI Agents Crash Course - YouTube",
    dwellSeconds: 180,
    nodeId,
  });
  assert.equal(video.emit, true);
  assert.equal(video.intentChannel, "video");
  assert.equal(video.intentStage, "educational-tutorial");
  assert.equal(video.payload.topic, "artificial-intelligence");
  assert.ok(!JSON.stringify(video.payload).includes("dQw4w9WgXcQ"));
  assert.ok(!JSON.stringify(video.payload).includes("youtube.com"));
});

test("Local-first sessionStore auto-groups sessions, searches 6 months ago locally, and scopes single-session chat", () => {
  const nowSec = 1797680000;
  const sixMoAgo = nowSec - 182 * 86400;

  let sessions = [];
  sessions = upsertLocalSessionEntry(sessions, {
    host: "cleanenergy.example.org",
    pathClean: "/solar/solid-state-batteries",
    titleClean: "Solid-State Solar Storage Guide",
    topic: "clean-energy",
    intentChannel: "news",
    intentStage: "editorial-deep-read",
    dwellSeconds: 180,
    visitedAt: sixMoAgo,
  });
  sessions = upsertLocalSessionEntry(sessions, {
    host: "amazon.com",
    pathClean: "/dp/running-shoes",
    titleClean: "Hoka Trail Running Shoes",
    topic: "running-shoes",
    intentChannel: "ecommerce",
    intentStage: "product-research",
    dwellSeconds: 95,
    visitedAt: nowSec - 120,
  });

  assert.equal(sessions.length, 2);
  assert.equal(sessions[0].title, "Shopping: Running & Footwear");
  assert.equal(sessions[1].title, "Reading: Clean Energy & Solar");

  // Client-side 6-months-ago filter runs 100% locally in user browser
  const sixMoOnly = filterLocalSessions(sessions, { preset: "6m", nowSec });
  assert.equal(sixMoOnly.length, 1);
  assert.equal(sixMoOnly[0].entries[0].cleanUrl, "https://cleanenergy.example.org/solar/solid-state-batteries");

  // Single-session chat selection scopes strictly to the clicked session
  const focused = selectSessionsForChat(sessions, "Summarize this", sessions[1].sessionId, nowSec);
  assert.equal(focused.selected.length, 1);
  assert.equal(focused.selected[0].sessionId, sessions[1].sessionId);

  // Looking Back finds the 6-months-ago session automatically
  const lb = findLookingBackSession(sessions, nowSec);
  assert.ok(lb);
  assert.equal(lb.agoLabel, "6 months ago");
  assert.equal(lb.session.sessionId, sessions[1].sessionId);

  // Format clean Markdown for 1-click Copy to AI Agent (Claude/ChatGPT/Cursor)
  const md = formatSessionMarkdown(sessions[1]);
  assert.ok(md.includes("# Living History Session: Reading: Clean Energy & Solar"));
  assert.ok(md.includes("https://cleanenergy.example.org/solar/solid-state-batteries"));

  // Idea Evolution query sorts chronologically (oldest -> newest)
  const evo = selectSessionsForChat(sessions, "How has my research evolved over time?", "", nowSec);
  assert.equal(evo.scopeLabel, "Idea Evolution (Oldest → Newest)");
  assert.equal(evo.selected.length, 2);
  assert.ok(evo.selected[0].startedAt < evo.selected[1].startedAt);

  // Engagement milestones enrich the local session cleanly without duplicating read/video tiers
  sessions = attachSessionEngagement(sessions, { badge: "📖 50% read", scrollDepthPct: 55, visitedAt: nowSec - 120 });
  sessions = attachSessionEngagement(sessions, { badge: "📖 75% read", scrollDepthPct: 80, visitedAt: nowSec - 120 });
  sessions = attachSessionEngagement(sessions, { badge: "🛒 Cart intent", visitedAt: nowSec - 120 });
  assert.deepEqual(sessions[0].highlights, ["📖 75% read", "🛒 Cart intent"]);
  assert.equal(sessions[0].maxScrollPct, 80);
});

test("Safe richer intent observers enforce zero keystrokes, zero form inputs, and store-safe milestones", () => {
  // 1. Scroll depth + active read milestones ignore quick bounces
  assert.equal(classifyScrollMilestone(80, 3), null);
  assert.equal(classifyScrollMilestone(78, 14)?.intentStage, "read-75");
  assert.equal(classifyScrollMilestone(92, 20)?.intentStage, "read-90");

  // 2. Video watch milestones require >= 15s duration
  assert.equal(classifyVideoMilestone(5, 10), null);
  assert.equal(classifyVideoMilestone(76, 100)?.intentStage, "video-75");
  assert.equal(classifyVideoMilestone(95, 100)?.intentStage, "video-complete");

  // 3. High-intent shopping clicks & anonymous public CTA buttons
  assert.equal(classifyButtonClickIntent({ tagName: "BUTTON", text: "Add to Cart" })?.intentStage, "high-intent-cart");
  assert.equal(classifyButtonClickIntent({ tagName: "A", text: "Size Guide" })?.intentStage, "product-evaluation");
  assert.equal(classifyButtonClickIntent({ tagName: "BUTTON", text: "Request a Demo" })?.intentStage, "lead-intent");
  assert.equal(classifyButtonClickIntent({ tagName: "BUTTON", text: "Subscribe" })?.intentStage, "lead-intent");

  // 4. FAIL CLOSED on checkout/payment/login buttons AND all typed input elements
  assert.equal(classifyButtonClickIntent({ tagName: "BUTTON", text: "Place Order & Pay Now" }), null);
  assert.equal(classifyButtonClickIntent({ tagName: "BUTTON", text: "Sign In" }), null);
  assert.equal(isForbiddenInputElement({ tagName: "INPUT", inputType: "email" }), true);
  assert.equal(isForbiddenInputElement({ tagName: "INPUT", inputType: "password" }), true);
  assert.equal(isForbiddenInputElement({ tagName: "TEXTAREA" }), true);
  assert.equal(isForbiddenInputElement({ tagName: "DIV", isContentEditable: true }), true);
  assert.equal(classifyButtonClickIntent({ tagName: "INPUT", inputType: "text", text: "Request Demo" }), null);

  // 5. Static security audit on contentScript.js, background.js & popup.js (AMO/CWS compliance)
  const contentSrc = fs.readFileSync(path.join(extRoot, "src/contentScript.js"), "utf8");
  assert.ok(!/addEventListener\(\s*["'](keydown|keyup|keypress|input|change)["']/i.test(contentSrc));
  assert.ok(!/\.value\b/.test(contentSrc), "contentScript.js must never read .value on form inputs");
  assert.ok(
    !/sendMessage\([^)]*,\s*\(/.test(contentSrc),
    "contentScript.js must use Promise-based sendMessage (no callback 2nd arg that breaks Firefox)"
  );
  const bgSrc = fs.readFileSync(path.join(extRoot, "src/background.js"), "utf8");
  assert.ok(bgSrc.includes("if (sender?.tab)"), "background.js must block webpage tabs from privileged actions");
  const popupSrc = fs.readFileSync(path.join(extRoot, "popup.js"), "utf8");
  assert.ok(!/\.innerHTML\b/.test(popupSrc), "popup.js must use safe DOM APIs (zero innerHTML for AMO linter)");
  const manifest = JSON.parse(fs.readFileSync(path.join(extRoot, "manifest.json"), "utf8"));
  assert.ok(
    manifest.description.length <= 132,
    `Chrome Web Store requires manifest.description <= 132 chars (got ${manifest.description.length})`
  );
  assert.ok(
    Array.isArray(manifest.browser_specific_settings?.gecko?.data_collection_permissions?.required),
    "Firefox manifest must declare gecko.data_collection_permissions.required"
  );
  assert.equal(normalizeContentIntentEvent({ intentStage: "lead-intent" })?.intentChannel, "lead");
  assert.equal(normalizeContentIntentEvent({ intentStage: "arbitrary-text" }), null);

  // 6. Sprint 1 firewall hardening regressions: full-TLD crypto, SPA hash routes, intranet/link-local, port blocklist, title scrubbing
  assert.equal(evaluateUrlFirewall("https://jup.ag/swap/SOL-USDC").allowed, false);
  assert.equal(evaluateUrlFirewall("https://app.safe.global/home").allowed, false);
  assert.equal(evaluateUrlFirewall("https://shop.example.com/#/checkout").allowed, false);
  assert.equal(evaluateUrlFirewall("https://app.example.com/#/login").allowed, false);
  assert.equal(evaluateUrlFirewall("http://gitlab/org/repo").allowed, false);
  assert.equal(evaluateUrlFirewall("http://169.254.169.254/latest/meta-data/").allowed, false);
  assert.equal(evaluateUrlFirewall("https://sub.localhost/test").allowed, false);
  assert.equal(
    evaluateUrlFirewall("https://intranet.corp.com/docs", { customBlockedDomains: ["intranet.corp.com:8443"] }).allowed,
    false
  );
  const scrubbedSearch = sanitizeLocalVisitMeta(
    "my ssn 123-45-6789 alice@example.com - Google Search",
    "www.google.com",
    "/search",
    "clean-energy"
  );
  assert.equal(scrubbedSearch.titleClean, "Search: Clean Energy");
  assert.ok(!scrubbedSearch.titleClean.includes("123-45-6789"));
  const scrubbedTitle = sanitizeLocalVisitMeta("Order for alice@example.com 123-45-6789", "news.example.com", "/", "world-news");
  assert.ok(!scrubbedTitle.titleClean.includes("alice@example.com"));
  assert.ok(!scrubbedTitle.titleClean.includes("123-45-6789"));
});
