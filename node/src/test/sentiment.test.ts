import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import {
  analyzeSentimentBatchZeroPii,
  computeDpSentimentRollup,
  scoreTextLocalZeroPii,
} from "../agentic/sentiment";
import { FtdpStore } from "../store";
import { createFtdpServer } from "../server";
import { ensureAgenticState } from "../agentic/agenticStore";

function sha256Hex(v: string): string {
  return crypto.createHash("sha256").update(v).digest("hex");
}

test("scoreTextLocalZeroPii handles polarity, negation, intensifiers, emojis, aspects, emotions & discards PII hints", () => {
  const pos = scoreTextLocalZeroPii("I absolutely love the fast, transparent checkout and fair pricing! 🔥⭐");
  assert.equal(pos.polarity, "positive");
  assert.ok(pos.score > 0.5);
  assert.ok(pos.aspects.includes("price"));
  assert.ok(pos.aspects.includes("speed"));
  assert.ok(pos.aspects.includes("trust"));
  assert.ok(pos.emotions.includes("joy"));

  const negFlipped = scoreTextLocalZeroPii("Not good at all — super confusing interface, terrible support, slow loading.");
  assert.equal(negFlipped.polarity, "negative");
  assert.ok(negFlipped.score < -0.4);
  assert.ok(negFlipped.aspects.includes("ux"));
  assert.ok(negFlipped.aspects.includes("support"));
  assert.ok(negFlipped.aspects.includes("speed"));
  assert.ok(negFlipped.emotions.includes("confusion"));

  const withPii = scoreTextLocalZeroPii("Great privacy! Contact alice.secret@example.com or 555-867-5309");
  assert.equal(withPii.polarity, "positive");
  assert.equal(withPii.piiDetectedAndDiscarded, true);
  assert.ok(withPii.aspects.includes("security"));
  const serialized = JSON.stringify(withPii);
  assert.equal(serialized.includes("alice.secret@example.com"), false);
  assert.equal(serialized.includes("555-867-5309"), false);

  const neu = scoreTextLocalZeroPii("The store opens at nine on Tuesdays.");
  assert.equal(neu.polarity, "neutral");
});

test("computeDpSentimentRollup enforces k>=20 fail-closed suppression and user-level clamping", () => {
  const secret = "sentiment-test-secret";
  // 19 distinct users (< 20) MUST be suppressed
  const smallObs = Array.from({ length: 19 }, (_, i) => ({
    uidHash: `0x${sha256Hex(`u-small-${i}`)}`,
    topic: "reviews",
    score: 0.85,
  }));
  // Add 50 spam rows from user 0 — must NOT inflate distinct users past 19!
  for (let s = 0; s < 50; s++) {
    smallObs.push({ uidHash: smallObs[0].uidHash, topic: "reviews", score: -0.95 });
  }
  const suppressed = computeDpSentimentRollup({
    observations: smallObs,
    kThreshold: 20,
    epsilon: 1.0,
    seedSecret: secret,
    epochId: 100,
    unionId: "du_test",
  });
  assert.equal(suppressed.suppressed, true);
  assert.equal(suppressed.piiFields, 0);
  assert.equal(suppressed.rawTextIncluded, false);
  assert.equal("polarityCounts" in suppressed, false);

  // 25 distinct users (>= 20) releases DP-noised polarity, Net Sentiment Score, and clamped mean
  const bigObs = Array.from({ length: 25 }, (_, i) => ({
    uidHash: `0x${sha256Hex(`u-big-${i}`)}`,
    topic: "checkout",
    score: i < 20 ? 0.8 : -0.7,
    aspects: ["price" as const],
    emotions: [i < 20 ? ("joy" as const) : ("anger" as const)],
  }));
  // 1 Sybil user spamming 40 negative rows must still only count as 1 user
  for (let s = 0; s < 40; s++) {
    bigObs.push({
      uidHash: bigObs[24].uidHash,
      topic: "checkout",
      score: -1.0,
      aspects: ["price" as const],
      emotions: ["anger" as const],
    });
  }
  const ok = computeDpSentimentRollup({
    observations: bigObs,
    kThreshold: 20,
    epsilon: 1.2,
    seedSecret: secret,
    epochId: 101,
    unionId: "du_test",
  });
  assert.equal(ok.suppressed, false);
  if (!ok.suppressed) {
    assert.ok(typeof ok.meanSentiment === "number" && ok.meanSentiment > 0, `Clamped mean should remain positive, got ${ok.meanSentiment}`);
    assert.ok(typeof ok.netSentimentScore === "number" && ok.netSentimentScore > 0, `Net sentiment should remain positive, got ${ok.netSentimentScore}`);
    assert.equal(ok.piiFields, 0);
    assert.equal(ok.rawTextIncluded, false);
  }

  const batch = analyzeSentimentBatchZeroPii([
    "Love this product!",
    "Worst delay ever, refund please.",
    "Order arrived today.",
  ]);
  assert.equal(batch.ok, true);
  if (batch.ok) {
    assert.equal(batch.result.polarityCounts.positive, 1);
    assert.equal(batch.result.polarityCounts.negative, 1);
    assert.equal(batch.result.polarityCounts.neutral, 1);
    assert.equal(batch.result.rawTextStored, false);
    assert.equal(batch.result.rawTextReturned, false);
  }
});

test("POST /v1/sentiment/analyze and alg_ftdp_sentiment_pulse_v1 dry-run leak zero raw text or PII", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ftdp-sentiment-"));
  const store = new FtdpStore(tmpDir);
  try {
    const depId = `0x${"55".repeat(32)}`;
    const unionId = "ftdp-panorama-behavioral-ad-union";
    const nowSec = Math.floor(Date.now() / 1000);
    store.state.deployments[depId] = {
      id: depId,
      organizationId: "org-sent",
      name: "Sentiment News",
      adminAddress: "0x0000000000000000000000000000000000000001",
      flags: [],
      createdAt: nowSec - 3600,
    };
    store.state.unions[unionId] = {
      id: unionId,
      name: "Panorama Behavioral",
      chainMode: "solana",
      solana: {
        cluster: "mainnet-beta",
        programId: "5wHkEuLUCebJJ99fTbCqDJsHd6sY2ydfabcUTSb1y8uK",
        splitterPda: "5wHkEuLUCebJJ99fTbCqDJsHd6sY2ydfabcUTSb1y8uK",
        variant: "admin",
      },
      kind: "ADMIN_CONTROLLED",
      deploymentIds: [depId],
      createdAt: nowSec - 3600,
    };
    ensureAgenticState(store);

    // Seed 26 distinct consented users with sentiment/text signals (plus secret sentinel phrase)
    const secretPhrase = "ULTRA_SECRET_RAW_COMMENT_SENTINEL_991";
    for (let i = 0; i < 26; i++) {
      store.addRecord(depId, {
        meta: {
          recordId: `sent-${i}`,
          deploymentId: depId,
          uidHash: `0x${sha256Hex(`sent-user-${i}`)}`,
          timestamp: nowSec - 60,
          schemaVersion: "1.0.0",
          source: "webSdk",
        },
        flags: "3",
        anon: {
          topic: "product-reviews",
          event: "comment",
          text:
            i < 22
              ? `Awesome fast secure site ${secretPhrase} private@example.com`
              : `Broken slow scam ${secretPhrase}`,
        },
      });
    }

    const srv = createFtdpServer({
      store,
      apiKey: "sent-admin-key",
      jwtSecret: "sent-jwt-secret-0123456789abcdef",
    });

    // Reject empty/invalid payload
    const badRes = await srv.fetchImpl("http://ftdp.local/v1/sentiment/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items: [] }),
    });
    assert.equal(badRes.status, 400);

    // Analyze batch ephemerally (never echoes raw text or PII)
    const res = await srv.fetchImpl("http://ftdp.local/v1/sentiment/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        items: [
          `Amazing trustworthy privacy shield ${secretPhrase} secret@domain.org`,
          "Super confusing checkout and awful delay",
        ],
      }),
    });
    assert.equal(res.status, 200);
    const bodyText = await res.text();
    assert.equal(bodyText.includes(secretPhrase), false);
    assert.equal(bodyText.includes("secret@domain.org"), false);
    const parsed = JSON.parse(bodyText) as {
      piiFields: number;
      rawTextStored: boolean;
      rawTextReturned: boolean;
      polarityCounts: { positive: number; negative: number };
    };
    assert.equal(parsed.piiFields, 0);
    assert.equal(parsed.rawTextStored, false);
    assert.equal(parsed.rawTextReturned, false);
    assert.equal(parsed.polarityCounts.positive, 1);
    assert.equal(parsed.polarityCounts.negative, 1);

    // Run curated 9th V8-WASM kernel dry-run
    const runRes = await srv.fetchImpl(
      "http://ftdp.local/v1/compute/algorithms/alg_ftdp_sentiment_pulse_v1/run",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ unionId, dryRun: true, epsilon: 1.0 }),
      }
    );
    assert.equal(runRes.status, 200);
    const runText = await runRes.text();
    assert.equal(runText.includes(secretPhrase), false, "raw text must NEVER leak from C2D run");
    assert.equal(runText.includes("private@example.com"), false, "email must NEVER leak from C2D run");
    const runJson = JSON.parse(runText) as {
      output?: {
        wasmVerified?: boolean;
        analytics?: {
          algorithmFamily?: string;
          suppressed?: boolean;
          meanSentiment?: number;
          piiFields?: number;
          rawTextIncluded?: boolean;
        };
      };
    };
    const algOut = runJson.output?.analytics;
    assert.equal(runJson.output?.wasmVerified, true);
    assert.equal(algOut?.algorithmFamily, "opendp-user-level-sentiment-pulse");
    assert.equal(algOut?.suppressed, false);
    assert.equal(algOut?.piiFields, 0);
    assert.equal(algOut?.rawTextIncluded, false);
    assert.equal(typeof algOut?.meanSentiment, "number");

    // Verify broadened PII hint detection discards IPv4/API-token patterns without echoing raw text
    const piiRes = await srv.fetchImpl("http://ftdp.local/v1/sentiment/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items: ["Great service from 203.0.113.42 with token sk-testsecretkey1234567890"] }),
    });
    assert.equal(piiRes.status, 200);
    const piiText = await piiRes.text();
    assert.equal(piiText.includes("203.0.113.42"), false);
    assert.equal(piiText.includes("sk-testsecretkey1234567890"), false);
    const piiJson = JSON.parse(piiText) as { items: Array<{ piiDetectedAndDiscarded: boolean }> };
    assert.equal(piiJson.items[0].piiDetectedAndDiscarded, true);
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
