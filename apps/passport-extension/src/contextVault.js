/**
 * Living History App — Portable "Bring Your Own Context" (BYOC) AI Memory Vault (v3.12.0, MIT)
 *
 * Lets users carry their encrypted taste & research graph across any AI app or device
 * with zero Big Tech lock-in:
 *   1. `buildPortableContextSummary` produces zero-PII Markdown/JSON taste graphs (`traits_only`
 *      emits zero URLs, hosts, titles, or timestamps).
 *   2. `buildLocalTraitCandidate` computes coarse trait buckets locally for BLS12-381 Groth16 proving.
 *   3. `encryptPortableVaultBundle` / `decryptPortableVaultBundle` use WebCrypto PBKDF2-SHA256
 *      (210,000 iterations) + AES-256-GCM so passphrases never leave the browser.
 *   4. `buildContextMcpConfig` produces ready-to-paste MCP config JSON for Claude / Cursor / agents.
 */

import { scrubPiiPreservePunctuation } from "./firewall.js";

export const VAULT_BUNDLE_FORMAT = "ftdp-memory-vault.v1";
export const MIN_PBKDF2_ITERATIONS = 210_000;
export const MAX_PBKDF2_ITERATIONS = 2_000_000;
export const DEFAULT_PBKDF2_ITERATIONS = 600_000;

function buildVaultAadBytes(meta) {
  return new TextEncoder().encode(
    JSON.stringify({
      format: meta.format,
      kdf: meta.kdf,
      iterations: meta.iterations,
      cipher: meta.cipher,
      saltB64: meta.saltB64,
      sessionCount: meta.sessionCount,
      exportedAt: meta.exportedAt,
    })
  );
}

function bytesToBase64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function base64ToBytes(b64) {
  const bin = atob(String(b64 || "").trim());
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function humanizeSlug(slug) {
  return String(slug || "general-web")
    .split(/[-_]+/)
    .filter(Boolean)
    .map((p) => p[0].toUpperCase() + p.slice(1))
    .join(" ");
}

function toSessionBucket(count) {
  if (count >= 10) return "10+";
  if (count >= 3) return "3-9";
  return "1-2";
}

function toDwellTier(totalDwellSeconds) {
  if (totalDwellSeconds >= 1800) return "deep-researcher";
  if (totalDwellSeconds >= 300) return "engaged";
  return "casual";
}

/**
 * Generates a portable, zero-PII context summary from local browser sessions.
 * `traits_only` strictly strips all URLs, hostnames, page titles, and raw timestamps.
 */
export function buildPortableContextSummary(localSessions, opts = {}) {
  const scope =
    opts.scope === "topic_summaries" || opts.scope === "full_clean_sessions"
      ? opts.scope
      : "traits_only";
  const lookbackDays = Math.max(1, Math.min(365, Math.round(Number(opts.lookbackDays || 90))));
  const nowSec = Math.floor((opts.nowMs ?? Date.now()) / 1000);
  const cutoffSec = nowSec - lookbackDays * 86_400;
  const allowedTopics = Array.isArray(opts.allowedTopics) && opts.allowedTopics.length > 0
    ? opts.allowedTopics.map((t) => String(t || "").trim().toLowerCase()).filter(Boolean)
    : ["*"];
  const allowAll = allowedTopics.includes("*");

  const sessions = (Array.isArray(localSessions) ? localSessions : []).filter((s) => {
    const ts = Number(s?.endedAt || s?.startedAt || 0);
    if (ts > 0 && ts < cutoffSec) return false;
    if (allowAll) return true;
    return (s?.topics || []).some((t) => allowedTopics.includes(String(t || "").toLowerCase()));
  });

  const topicMap = new Map();
  const intentChannels = {};

  for (const s of sessions) {
    const uniqueTopics = new Set((s?.topics || []).map((t) => String(t || "").toLowerCase()).filter(Boolean));
    for (const t of uniqueTopics) {
      if (!allowAll && !allowedTopics.includes(t)) continue;
      const cur = topicMap.get(t) || { sessions: 0, dwellSec: 0 };
      cur.sessions += 1;
      cur.dwellSec += Math.max(0, Number(s?.totalDwellSeconds || 0));
      topicMap.set(t, cur);
    }
    for (const e of s?.entries || []) {
      const ch = String(e?.intentChannel || "web");
      intentChannels[ch] = (intentChannels[ch] || 0) + 1;
    }
  }

  const topTopics = Array.from(topicMap.entries())
    .sort((a, b) => b[1].sessions - a[1].sessions || b[1].dwellSec - a[1].dwellSec)
    .slice(0, 15)
    .map(([topic, info]) => ({
      topic,
      topicLabel: humanizeSlug(topic),
      sessionCountBucket: toSessionBucket(info.sessions),
      dwellTier: toDwellTier(info.dwellSec),
    }));

  const mdLines = [
    "# My Portable Living History Context (BYOC · 0 Bytes PII)",
    `- **Scope:** \`${scope}\``,
    `- **Timeframe:** Last ${lookbackDays} days`,
    "- **Taste & Research Graph:**",
    ...(topTopics.length > 0
      ? topTopics.map(
          (t) => `  - **${t.topicLabel}** (\`${t.topic}\`): ${t.sessionCountBucket} sessions · ${t.dwellTier}`
        )
      : ["  - No matching local sessions recorded yet."]),
  ];

  if (scope === "topic_summaries" && sessions.length > 0) {
    mdLines.push("- **Recent Scrubbed Summaries (zero URLs):**");
    for (const s of sessions.slice(0, 15)) {
      const safeTitle = scrubPiiPreservePunctuation(String(s.title || "Research session"), 120, "[redacted]");
      mdLines.push(`  - ${safeTitle} (${(s.topics || []).join(", ")})`);
    }
  } else if (scope === "full_clean_sessions" && sessions.length > 0) {
    mdLines.push("- **Recent Clean Sessions:**");
    for (const s of sessions.slice(0, 15)) {
      const safeTitle = scrubPiiPreservePunctuation(String(s.title || "Session"), 120, "[redacted]");
      const safeSummary = scrubPiiPreservePunctuation(String(s.summary || ""), 220, "[redacted]");
      mdLines.push(`  - ${safeTitle}: ${safeSummary}`);
    }
  }

  return {
    scope,
    piiFields: 0,
    lookbackDays,
    topTopics,
    intentChannels,
    markdown: mdLines.join("\n"),
  };
}

/**
 * Extracts a coarse trait candidate `{ topic, sessionBucket, dwellTier, regionCohort? }`
 * from local sessions without sending any URLs, hosts, or titles off-device.
 */
export function buildLocalTraitCandidate(localSessions, { topic, regionCohort } = {}) {
  const cleanTopic = String(topic || "").trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(cleanTopic)) {
    return { ok: false, error: "Select a valid canonical topic slug" };
  }
  const cleanRegion = regionCohort ? String(regionCohort).trim().toUpperCase() : undefined;
  if (cleanRegion && !/^[A-Z]{2}$/.test(cleanRegion)) {
    return { ok: false, error: "Region code must be a 2-letter ISO code (e.g. US)" };
  }
  const matching = (Array.isArray(localSessions) ? localSessions : []).filter((s) =>
    (s?.topics || []).some((t) => String(t || "").toLowerCase() === cleanTopic)
  );
  if (matching.length === 0) {
    return { ok: false, error: `No local sessions found for topic "${cleanTopic}"` };
  }
  const totalDwell = matching.reduce((acc, s) => acc + Math.max(0, Number(s?.totalDwellSeconds || 0)), 0);
  return {
    ok: true,
    localSummary: {
      topic: cleanTopic,
      sessionBucket: toSessionBucket(matching.length),
      dwellTier: toDwellTier(totalDwell),
      ...(cleanRegion ? { regionCohort: cleanRegion } : {}),
    },
  };
}

async function deriveAesKeyFromPassphrase(passphrase, saltBytes, iterations = DEFAULT_PBKDF2_ITERATIONS) {
  const iter = Number(iterations);
  if (!Number.isInteger(iter) || iter < MIN_PBKDF2_ITERATIONS || iter > MAX_PBKDF2_ITERATIONS) {
    throw new Error(`Invalid PBKDF2 iteration count (must be integer between ${MIN_PBKDF2_ITERATIONS} and ${MAX_PBKDF2_ITERATIONS})`);
  }
  const enc = new TextEncoder();
  const baseKey = await globalThis.crypto.subtle.importKey(
    "raw",
    enc.encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  return globalThis.crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: saltBytes,
      iterations: iter,
      hash: "SHA-256",
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

/**
 * Encrypts local Living History sessions into a portable `.ftdp-vault.json` envelope
 * using PBKDF2-SHA256 (600,000 iterations) + AES-256-GCM with metadata AAD directly in the browser.
 */
export async function encryptPortableVaultBundle(localSessions, passphrase) {
  const pw = String(passphrase || "");
  if (pw.length < 8) {
    throw new Error("Passphrase must be at least 8 characters");
  }
  const safeSessions = Array.isArray(localSessions) ? localSessions : [];
  const exportedAt = Math.floor(Date.now() / 1000);
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const saltB64 = bytesToBase64(salt);
  const iterations = DEFAULT_PBKDF2_ITERATIONS;
  const meta = {
    format: VAULT_BUNDLE_FORMAT,
    kdf: "PBKDF2-SHA256",
    iterations,
    cipher: "AES-256-GCM",
    saltB64,
    sessionCount: safeSessions.length,
    exportedAt,
  };
  const key = await deriveAesKeyFromPassphrase(pw, salt, iterations);
  const plaintext = new TextEncoder().encode(
    JSON.stringify({
      sessions: safeSessions,
      exportedAt,
    })
  );
  const additionalData = buildVaultAadBytes(meta);
  const ciphertext = new Uint8Array(
    await globalThis.crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData }, key, plaintext)
  );
  return {
    ...meta,
    ivB64: bytesToBase64(iv),
    ciphertextB64: bytesToBase64(ciphertext),
  };
}

/**
 * Decrypts and validates a portable `.ftdp-vault.json` envelope in the browser.
 */
export async function decryptPortableVaultBundle(bundleObj, passphrase) {
  if (!bundleObj || bundleObj.format !== VAULT_BUNDLE_FORMAT) {
    throw new Error("Unrecognized vault file format (expected ftdp-memory-vault.v1)");
  }
  if (bundleObj.kdf !== "PBKDF2-SHA256" || bundleObj.cipher !== "AES-256-GCM") {
    throw new Error("Unsupported vault KDF or cipher");
  }
  const iterations = Number(bundleObj.iterations);
  if (!Number.isInteger(iterations) || iterations < MIN_PBKDF2_ITERATIONS || iterations > MAX_PBKDF2_ITERATIONS) {
    throw new Error(
      `Invalid vault PBKDF2 iteration count (expected integer between ${MIN_PBKDF2_ITERATIONS} and ${MAX_PBKDF2_ITERATIONS})`
    );
  }
  const pw = String(passphrase || "");
  if (pw.length < 8) {
    throw new Error("Passphrase must be at least 8 characters");
  }
  const salt = base64ToBytes(bundleObj.saltB64);
  const iv = base64ToBytes(bundleObj.ivB64);
  if (salt.length !== 16 || iv.length !== 12) {
    throw new Error("Invalid vault salt or IV length");
  }
  const ciphertext = base64ToBytes(bundleObj.ciphertextB64);
  const key = await deriveAesKeyFromPassphrase(pw, salt, iterations);
  const additionalData = buildVaultAadBytes({
    format: bundleObj.format,
    kdf: bundleObj.kdf,
    iterations,
    cipher: bundleObj.cipher,
    saltB64: bundleObj.saltB64,
    sessionCount: bundleObj.sessionCount,
    exportedAt: bundleObj.exportedAt,
  });
  const plainBuf = await globalThis.crypto.subtle.decrypt(
    { name: "AES-GCM", iv, additionalData },
    key,
    ciphertext
  );
  const parsed = JSON.parse(new TextDecoder().decode(plainBuf));
  if (!Array.isArray(parsed?.sessions)) {
    throw new Error("Decrypted vault bundle is missing sessions array");
  }
  return parsed.sessions;
}

export function buildContextMcpConfig(contextToken, nodeUrl = "https://ftdp-node-production.up.railway.app") {
  const cleanApi = String(nodeUrl || "").replace(/\/+$/, "");
  return JSON.stringify(
    {
      mcpServers: {
        "ftdp-living-history-context": {
          transport: "streamable-http",
          url: `${cleanApi}/mcp`,
          tool: "ftdp_read_user_context",
          headers: {
            "x-ftdp-context-token": String(contextToken || ""),
          },
          directReadEndpoint: `${cleanApi}/v1/living-history/context-grants/read`,
        },
      },
    },
    null,
    2
  );
}
