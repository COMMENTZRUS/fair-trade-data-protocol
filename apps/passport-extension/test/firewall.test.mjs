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
} from "../src/firewall.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extRoot = path.resolve(__dirname, "..");

test("Manifest V3 declares minimal permissions and Chrome/Firefox compatibility", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(extRoot, "manifest.json"), "utf8"));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.name, "Fair Trade Data Passport");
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
