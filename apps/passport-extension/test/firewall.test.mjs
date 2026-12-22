import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildZeroPiiPassportSignal,
  classifyCoarseTopic,
  DEFAULT_DATA_UNIONS,
  DEFAULT_SELECTED_UNION_IDS,
  detectPayoutRail,
  evaluateUrlFirewall,
  sanitizeLocalVisitMeta,
} from "../src/firewall.js";
import { createRequire } from "node:module";
import {
  computeRisc0ReceiptClaimWebCrypto,
  computeWitnessBundleDigest,
  validateCustomNodeUrl,
  verifySolanaMainnetCrossCheck,
  verifyWitnessBundle,
} from "../src/lightNode.js";
import {
  PINNED_GROTH16_VK_DIGEST,
  PINNED_RISC0_IMAGE_ID,
  PINNED_SOLANA_MAINNET,
} from "../src/pinnedTrustAnchor.js";
import {
  attachSessionEngagement,
  buildLocalHistoryProfile,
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

test("Manifest V3 declares minimal permissions, native sidebar, and Chrome/Firefox compatibility", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(extRoot, "manifest.json"), "utf8"));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, "3.4.2");
  assert.equal(manifest.name, "Living History App");
  assert.ok(!manifest.permissions.includes("cookies"), "Extension must NEVER request cookies permission");
  assert.ok(!manifest.permissions.includes("history"), "Extension must NEVER request browsing history permission");
  assert.ok(!manifest.permissions.includes("<all_urls>"), "Extension must NEVER request <all_urls> permission");
  assert.equal(manifest.action?.default_popup, undefined, "Sidebar mode must omit action.default_popup");
  assert.equal(manifest.side_panel?.default_path, "popup.html", "Chrome/Brave side_panel must point to popup.html");
  assert.equal(manifest.sidebar_action?.default_panel, "popup.html", "Firefox sidebar_action must point to popup.html");
  assert.ok(manifest.browser_specific_settings?.gecko?.id, "Firefox Gecko manifest ID must be present");
  assert.equal(manifest.commands?._execute_action?.suggested_key?.default, "Alt+X");
  assert.equal(manifest.commands?._execute_action?.suggested_key?.mac, "Alt+X");
  for (const size of ["16", "48", "128"]) {
    assert.ok(fs.existsSync(path.join(extRoot, manifest.icons[size])), `Icon ${size}px must exist`);
  }

  const bgSrc = fs.readFileSync(path.join(extRoot, "src", "background.js"), "utf8");
  assert.match(bgSrc, /openPanelOnActionClick:\s*true/, "Chrome/Brave must open Side Panel on toolbar click");
  assert.match(bgSrc, /sidebarAction\??\.toggle/, "Firefox must toggle native sidebar on toolbar click");

  const zipBuilderSrc = fs.readFileSync(path.join(extRoot, "scripts", "build-zips.mjs"), "utf8");
  assert.match(zipBuilderSrc, /filter\(\(p\)\s*=>\s*p\s*!==\s*"sidePanel"\)/, "Firefox ZIP must strip Chromium-only sidePanel permission");
  assert.match(zipBuilderSrc, /side_panel:\s*baseManifest\.side_panel/, "Chromium ZIP must include side_panel");
  assert.match(zipBuilderSrc, /commands:\s*baseManifest\.commands/, "Chromium ZIP must include _execute_action shortcut");
  assert.match(zipBuilderSrc, /sidebar_action:\s*baseManifest\.sidebar_action/, "Firefox ZIP must include sidebar_action");
  assert.match(zipBuilderSrc, /_execute_sidebar_action/, "Firefox ZIP must emit _execute_sidebar_action shortcut");

  const popupHtml = fs.readFileSync(path.join(extRoot, "popup.html"), "utf8");
  const chatBtnIdx = popupHtml.indexOf('id="tabBtnChat"');
  const historyBtnIdx = popupHtml.indexOf('id="tabBtnHistory"');
  assert.ok(chatBtnIdx > -1 && historyBtnIdx > chatBtnIdx, "Living History AI Chat tab must appear before Sessions tab");
  assert.match(popupHtml, /class="tab-btn active"[^>]*id="tabBtnChat"[^>]*>[^<]*Living History AI Chat/, "Chat tab must be active and labeled Living History AI Chat");
  assert.match(popupHtml, /class="tab-btn"[^>]*id="tabBtnHistory"[^>]*>[^<]*Sessions/, "Second tab must be labeled Sessions");
  assert.match(popupHtml, /class="tab-panel chat-panel active" id="panel-chat"/, "Chat panel must be active by default");
  assert.match(popupHtml, /class="tab-panel" id="panel-history"/, "Sessions panel must not be active by default");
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
  // Use the hardcoded trust anchor + REAL BLS12-381 Groth16 proof generated by @ftdp/node
  const requireFromNode = createRequire(path.resolve(extRoot, "..", "..", "node", "package.json"));
  const { proveFtdpEpochGroth16 } = requireFromNode("./dist/agentic/groth16Prover.js");

  const pinnedImageId = PINNED_RISC0_IMAGE_ID;
  const journalDigest = "0x" + "34".repeat(32);
  const claim = await computeRisc0ReceiptClaimWebCrypto(pinnedImageId, journalDigest);
  const generated = proveFtdpEpochGroth16({
    splitClaim: claim.splitClaim,
    piiFields: 0,
    epochSaltHex: "0x" + "cc".repeat(32),
  });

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
        splitClaim: claim.splitClaim,
        proofMode: "risc0-groth16-verified",
        groth16Verified: true,
        groth16Proof: generated.proof,
        groth16PublicInputs: generated.publicInputs,
      },
    },
  ];
  const nowSec = Math.floor(Date.now() / 1000);
  const digest = await computeWitnessBundleDigest(sampleUnions);
  const valid = await verifyWitnessBundle({
    bundleVersion: "FTDP_LIGHT_WITNESS_V1",
    pinnedImageId,
    groth16VkDigest: PINNED_GROTH16_VK_DIGEST,
    timestamp: nowSec,
    unions: sampleUnions,
    networkDigest: digest,
  });
  assert.equal(valid.valid, true, valid.reason || "Expected valid Groth16 bundle");
  assert.equal(valid.unionsVerified, 1);
  assert.equal(valid.risc0ClaimsVerified, true);
  assert.equal(valid.groth16PairingVerifiedCount, 1);
  assert.equal(valid.pinnedTrustAnchorVerified, true);
  assert.equal(valid.verifiedNetworkDigest, digest);

  // C-3: Omitted groth16Proof (even with groth16Verified: false), missing VK digest, or stale/missing timestamp MUST fail closed
  const missingProofUnions = [
    { ...sampleUnions[0], zkClaim: { ...sampleUnions[0].zkClaim, groth16Verified: false, groth16Proof: null } },
  ];
  const missingProof = await verifyWitnessBundle({
    bundleVersion: "FTDP_LIGHT_WITNESS_V1",
    pinnedImageId,
    groth16VkDigest: PINNED_GROTH16_VK_DIGEST,
    timestamp: nowSec,
    unions: missingProofUnions,
    networkDigest: await computeWitnessBundleDigest(missingProofUnions),
  });
  assert.equal(missingProof.valid, false);
  assert.match(missingProof.reason, /missing required BLS12-381 Groth16/i);

  const missingVkDigest = await verifyWitnessBundle({
    bundleVersion: "FTDP_LIGHT_WITNESS_V1",
    pinnedImageId,
    timestamp: nowSec,
    unions: sampleUnions,
    networkDigest: digest,
  });
  assert.equal(missingVkDigest.valid, false);
  assert.match(missingVkDigest.reason, /Missing or untrusted Groth16 Verifying Key/i);

  const staleTs = await verifyWitnessBundle({
    bundleVersion: "FTDP_LIGHT_WITNESS_V1",
    pinnedImageId,
    groth16VkDigest: PINNED_GROTH16_VK_DIGEST,
    timestamp: nowSec - 7200,
    unions: sampleUnions,
    networkDigest: digest,
  });
  assert.equal(staleTs.valid, false);
  assert.match(staleTs.reason, /freshness window/i);

  // Tampered Groth16 proof coordinate MUST fail real BLS12-381 pairing equation
  const badProofUnions = [
    {
      ...sampleUnions[0],
      zkClaim: {
        ...sampleUnions[0].zkClaim,
        groth16Proof: {
          ...generated.proof,
          c: generated.proof.a, // valid G1 point but wrong proof element -> pairing fails!
        },
      },
    },
  ];
  const badProof = await verifyWitnessBundle({
    bundleVersion: "FTDP_LIGHT_WITNESS_V1",
    pinnedImageId,
    groth16VkDigest: PINNED_GROTH16_VK_DIGEST,
    timestamp: nowSec,
    unions: badProofUnions,
    networkDigest: await computeWitnessBundleDigest(badProofUnions),
  });
  assert.equal(badProof.valid, false);
  assert.match(badProof.reason, /Groth16 pairing FAILED/i);

  // Compromised server trying to swap pinnedImageId or VK digest MUST be rejected by hardcoded trust anchor
  const spoofedImg = await verifyWitnessBundle({
    bundleVersion: "FTDP_LIGHT_WITNESS_V1",
    pinnedImageId: "0x" + "12".repeat(32),
    groth16VkDigest: PINNED_GROTH16_VK_DIGEST,
    timestamp: nowSec,
    unions: sampleUnions,
    networkDigest: digest,
  });
  assert.equal(spoofedImg.valid, false);
  assert.match(spoofedImg.reason, /Untrusted RISC Zero imageId/i);

  const spoofedVk = await verifyWitnessBundle({
    bundleVersion: "FTDP_LIGHT_WITNESS_V1",
    pinnedImageId,
    groth16VkDigest: "0x" + "99".repeat(32),
    timestamp: nowSec,
    unions: sampleUnions,
    networkDigest: digest,
  });
  assert.equal(spoofedVk.valid, false);
  assert.match(spoofedVk.reason, /Untrusted Groth16 Verifying Key/i);

  // Tampered RISC Zero claimDigest must fail closed
  const badClaimUnions = [
    { ...sampleUnions[0], zkClaim: { ...sampleUnions[0].zkClaim, claimDigest: "0x" + "ee".repeat(32) } },
  ];
  const badClaim = await verifyWitnessBundle({
    bundleVersion: "FTDP_LIGHT_WITNESS_V1",
    pinnedImageId,
    groth16VkDigest: PINNED_GROTH16_VK_DIGEST,
    timestamp: nowSec,
    unions: badClaimUnions,
    networkDigest: await computeWitnessBundleDigest(badClaimUnions),
  });
  assert.equal(badClaim.valid, false);
  assert.match(badClaim.reason, /ReceiptClaim digest mismatch/i);

  // Tampered digest must fail closed
  const tampered = await verifyWitnessBundle({
    bundleVersion: "FTDP_LIGHT_WITNESS_V1",
    pinnedImageId,
    groth16VkDigest: PINNED_GROTH16_VK_DIGEST,
    timestamp: nowSec,
    unions: sampleUnions,
    networkDigest: "0x" + "ff".repeat(32),
  });
  assert.equal(tampered.valid, false);
  assert.match(tampered.reason, /mismatch/i);

  // Non-zero piiFields must fail closed
  const leaky = await verifyWitnessBundle({
    bundleVersion: "FTDP_LIGHT_WITNESS_V1",
    pinnedImageId,
    groth16VkDigest: PINNED_GROTH16_VK_DIGEST,
    timestamp: nowSec,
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
  // v3.3.0: wildcard https://*/* MUST stay inside optional_host_permissions, NEVER mandatory host_permissions
  assert.ok(
    !(manifest.host_permissions || []).includes("https://*/*"),
    "Wildcard https://*/* must NOT be in mandatory host_permissions"
  );
  assert.ok(
    (manifest.optional_host_permissions || []).includes("https://*/*"),
    "Custom federated node URL requires optional_host_permissions"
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

  // 7. Bundled BLS12-381 verifier is clean unminified JS with zero eval / new Function
  const verifierSrc = fs.readFileSync(path.join(extRoot, "src", "bls12381Groth16.js"), "utf8");
  assert.ok(!/\beval\s*\(|new\s+Function\s*\(/i.test(verifierSrc), "bls12381Groth16.js must not use eval/Function");
});

test("Solana Mainnet-Beta multi-RPC cross-check verifies deployed programs, SPL Memo epoch anchor & hard-fails on spoofing", async () => {
  const networkDigest = "0x" + "ab".repeat(32);
  const imgShort = PINNED_RISC0_IMAGE_ID.slice(0, 18);
  const vkShort = PINNED_GROTH16_VK_DIGEST.slice(0, 18);
  const arTxId = "TestArweaveProofTxId12345678901234567890123";
  const goodMemo = `ftdp:zk-epoch:v1|${networkDigest}|img=${imgShort}|vk=${vkShort}|u=10|pii=0|ar=${arTxId}`;
  const fakeTxSig = "5xFakeSo1anaMemoTxSig1111111111111111111111111111111111111111111111111111111111111111111";

  const nowSec = Math.floor(Date.now() / 1000);
  const authorizedSigner = PINNED_SOLANA_MAINNET.authorizedAnchorSigners[0];

  const makeMockRpcFetch = ({
    memoText = goodMemo,
    adminOwner = PINNED_SOLANA_MAINNET.bpfUpgradeableLoader,
    signerPubkey = authorizedSigner,
    blockTime = nowSec - 60,
    includeMemoIx = true,
  } = {}) =>
    async (_url, init) => {
      const req = JSON.parse(init.body);
      if (req.method === "getMultipleAccounts") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: {
              context: { slot: 484177900 },
              value: [
                { executable: true, owner: adminOwner, lamports: 422300 },
                { executable: true, owner: PINNED_SOLANA_MAINNET.bpfUpgradeableLoader, lamports: 833120 },
                { executable: false, owner: PINNED_SOLANA_MAINNET.adminUnionProgramId, lamports: 2000000 },
              ],
            },
          }),
          { status: 200 }
        );
      }
      if (req.method === "getTransaction") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: {
              blockTime,
              meta: { err: null, logMessages: [`Program log: Memo (len 120): "${memoText}"`] },
              transaction: {
                message: {
                  accountKeys: [{ pubkey: signerPubkey, signer: true }],
                  instructions: includeMemoIx
                    ? [{ program: "spl-memo", programId: PINNED_SOLANA_MAINNET.memoProgramId, parsed: memoText }]
                    : [],
                },
              },
            },
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 400 });
    };

  const bundle = {
    networkDigest,
    arweaveTxId: arTxId,
    arweaveUrl: `https://arweave.net/${arTxId}`,
    solanaAnchor: {
      adminUnionProgramId: PINNED_SOLANA_MAINNET.adminUnionProgramId,
      splUnionProgramId: PINNED_SOLANA_MAINNET.splUnionProgramId,
      splitterPda: PINNED_SOLANA_MAINNET.panoramaSplitterPda,
      latestEpochAnchor: {
        txSignature: fakeTxSig,
        networkDigest,
        explorerUrl: `https://solscan.io/tx/${fakeTxSig}`,
        arweaveTxId: arTxId,
        arweaveUrl: `https://arweave.net/${arTxId}`,
      },
    },
  };

  // 1. Valid 2-RPC consensus + valid finalized Memo tx + matching |ar=<txId> -> PASS
  const ok = await verifySolanaMainnetCrossCheck(bundle, { fetchImpl: makeMockRpcFetch() });
  assert.equal(ok.valid, true);
  assert.equal(ok.verified, true);
  assert.equal(ok.rpcsReached, 2);
  assert.equal(ok.epochMemoVerified, true);
  assert.equal(ok.arweaveMemoVerified, true);
  assert.equal(ok.arweaveUrl, `https://arweave.net/${arTxId}`);
  assert.equal(ok.status, "multi-rpc-consensus");

  // 1b. Mismatched advertised Arweave txId vs Solana Memo MUST hard-fail
  const badAr = await verifySolanaMainnetCrossCheck(
    {
      ...bundle,
      solanaAnchor: {
        ...bundle.solanaAnchor,
        latestEpochAnchor: { ...bundle.solanaAnchor.latestEpochAnchor, arweaveTxId: "SpoofedArTxId1234567890123456789012345678" },
      },
    },
    { fetchImpl: makeMockRpcFetch() }
  );
  assert.equal(badAr.valid, false);
  assert.equal(badAr.hardFailure, true);
  assert.match(badAr.reason, /Arweave/i);

  // 2. Spoofed Solana program ID reported by compromised API -> HARD-FAIL
  const spoofedPid = await verifySolanaMainnetCrossCheck(
    { ...bundle, solanaAnchor: { ...bundle.solanaAnchor, adminUnionProgramId: "EvilProgram11111111111111111111111111111111" } },
    { fetchImpl: makeMockRpcFetch() }
  );
  assert.equal(spoofedPid.valid, false);
  assert.equal(spoofedPid.hardFailure, true);

  // 3. On-chain Memo payload does NOT match verified networkDigest -> HARD-FAIL
  const badMemo = await verifySolanaMainnetCrossCheck(bundle, {
    fetchImpl: makeMockRpcFetch({ memoText: "ftdp:zk-epoch:v1|0x0000|pii=0" }),
  });
  assert.equal(badMemo.valid, false);
  assert.equal(badMemo.hardFailure, true);

  // 3b. Live traffic advancing bundle.networkDigest between 10-min epochs still verifies the finalized anchored epoch
  const advancedLive = await verifySolanaMainnetCrossCheck(
    {
      ...bundle,
      networkDigest: "0x" + "cd".repeat(32),
      solanaAnchor: {
        ...bundle.solanaAnchor,
        latestEpochAnchor: { ...bundle.solanaAnchor.latestEpochAnchor, networkDigest },
      },
    },
    { fetchImpl: makeMockRpcFetch() }
  );
  assert.equal(advancedLive.valid, true);
  assert.equal(advancedLive.epochMemoVerified, true);
  assert.equal(advancedLive.arweaveMemoVerified, true);
  assert.equal(advancedLive.epochMatchesLive, false);

  // 4. Both public RPCs offline -> soft-degrade gracefully without false tamper alert
  const offline = await verifySolanaMainnetCrossCheck(bundle, {
    fetchImpl: async () => {
      throw new Error("offline");
    },
  });
  assert.equal(offline.valid, true);
  assert.equal(offline.verified, false);
  assert.equal(offline.status, "offline");

  // 5. H-8: Unauthorized signer, spoofed logMessages without SPL Memo ix, and stale blockTime MUST hard-fail
  const badSigner = await verifySolanaMainnetCrossCheck(bundle, {
    fetchImpl: makeMockRpcFetch({ signerPubkey: "EvilSigner111111111111111111111111111111111" }),
  });
  assert.equal(badSigner.valid, false);
  assert.equal(badSigner.hardFailure, true);
  assert.match(badSigner.reason, /unauthorized wallet/i);

  const spoofedLog = await verifySolanaMainnetCrossCheck(bundle, {
    fetchImpl: makeMockRpcFetch({ includeMemoIx: false }),
  });
  assert.equal(spoofedLog.valid, false);
  assert.equal(spoofedLog.hardFailure, true);

  const staleAnchor = await verifySolanaMainnetCrossCheck(bundle, {
    fetchImpl: makeMockRpcFetch({ blockTime: nowSec - 30 * 86400 }),
  });
  assert.equal(staleAnchor.valid, false);
  assert.equal(staleAnchor.hardFailure, true);
  assert.match(staleAnchor.reason, /stale/i);
});

test("H-10: validateCustomNodeUrl blocks SSRF/private/metadata IPs, creds & cleartext HTTP", () => {
  const blocked = [
    "https://169.254.169.254/latest/meta-data",
    "https://10.0.0.1",
    "https://192.168.1.1",
    "https://172.16.0.5",
    "https://[::1]:4000",
    "https://metadata.google.internal",
    "https://user:pass@node.example.com",
    "http://node.example.com",
    "https://localhost:4000",
  ];
  for (const url of blocked) {
    assert.equal(validateCustomNodeUrl(url, false).ok, false, `Expected ${url} to be blocked`);
  }
  const ok = validateCustomNodeUrl("https://community-node.example.com:8443/api");
  assert.equal(ok.ok, true);
  assert.equal(ok.origin, "https://community-node.example.com:8443");
  assert.equal(ok.permissionPattern, "https://community-node.example.com/*");
});

test("All 10 live Data Unions are auto-selected by default on fresh install", () => {
  assert.equal(DEFAULT_DATA_UNIONS.length, 10);
  const ids = DEFAULT_DATA_UNIONS.map((u) => u.id);
  assert.equal(new Set(ids).size, 10, "All 10 Data Union IDs must be unique");
  assert.equal(DEFAULT_SELECTED_UNION_IDS.length, 10);
  assert.deepEqual(DEFAULT_SELECTED_UNION_IDS, ids);

  const bgSrc = fs.readFileSync(path.join(extRoot, "src", "background.js"), "utf8");
  assert.match(bgSrc, /selectedUnionIds:\s*\[\.\.\.DEFAULT_SELECTED_UNION_IDS\]/);
  assert.match(bgSrc, /if\s*\(!Array\.isArray\(storedSettings\.selectedUnionIds\)\)\s*\{\s*merged\.selectedUnionIds\s*=\s*\[\.\.\.DEFAULT_SELECTED_UNION_IDS\]/);
});

test("buildLocalHistoryProfile & selectSessionsForChat support reflective pattern reads", () => {
  const baseSec = Math.floor(Date.UTC(2026, 5, 1, 2, 0, 0) / 1000); // 02:00 UTC -> lateNight at tz=0
  const sessions = Array.from({ length: 16 }, (_, i) => ({
    sessionId: `lh_${i}`,
    startedAt: baseSec + i * 86400 * 7,
    endedAt: baseSec + i * 86400 * 7 + 600,
    title: `Session ${i}`,
    summary: `Summary ${i}`,
    topics: [i % 2 === 0 ? "artificial-intelligence" : "running-shoes"],
    totalDwellSeconds: (i + 1) * 120,
    highlights: i % 3 === 0 ? ["📖 75% read"] : [],
    entries: [
      {
        host: i % 2 === 0 ? "github.com" : "runnersworld.com",
        pathClean: `/item-${i}`,
        titleClean: `Article ${i}`,
        topic: i % 2 === 0 ? "artificial-intelligence" : "running-shoes",
        intentChannel: i % 2 === 0 ? "web" : "news",
        dwellSeconds: (i + 1) * 120,
      },
    ],
  }));

  const profile = buildLocalHistoryProfile(sessions, 0);
  assert.equal(profile.totalSessions, 16);
  assert.equal(profile.timeOfDay.lateNight, 16);
  assert.equal(profile.topTopics[0].topic, "running-shoes"); // even/odd dwell favors higher indices (odd)
  assert.equal(profile.topDomains.length, 2);
  assert.ok(profile.topHighlights.includes("📖 75% read"));

  const pick = selectSessionsForChat(sessions, "What does my browser history tell you about me?");
  assert.equal(pick.selected.length, 12);
  assert.match(pick.scopeLabel, /Personal Pattern Read/i);
  const pickedIds = new Set(pick.selected.map((s) => s.sessionId));
  assert.ok(pickedIds.has("lh_0"), "Should include earliest session for chronological spread");
  assert.ok(pickedIds.has("lh_15"), "Should include highest-dwell / latest session");
});
