#!/usr/bin/env node
/**
 * Zero-dependency TCPA & Consent Pre-Send Gate CLI for Shopify / WooCommerce / SMS ops.
 * Hashes phone numbers and emails locally with SHA-256 before calling `/v1/compliance/check`
 * (zero raw emails or phone numbers ever leave your machine).
 *
 * Examples:
 *   FTDP_DEPLOYMENT_ID=dep_... FTDP_WRITE_TOKEN=wt_... \
 *     node scripts/check-tcpa.mjs --purpose marketing_sms --tz America/New_York --phone +14155550100
 *
 *   FTDP_DEPLOYMENT_ID=dep_... FTDP_WRITE_TOKEN=wt_... \
 *     node scripts/check-tcpa.mjs --purpose marketing_sms --tz America/New_York --file recipients.txt
 */
import crypto from "node:crypto";
import fs from "node:fs";
import { pathToFileURL } from "node:url";

const DEFAULT_ENDPOINT = "https://ftdp-node-production.up.railway.app";

export function normalizeE164Phone(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const hasPlus = s.startsWith("+");
  let digits = s.replace(/\D/g, "");
  if (!digits) return "";
  if (!hasPlus && digits.length === 10) digits = `1${digits}`;
  const e164 = `+${digits}`;
  return /^\+[1-9]\d{6,14}$/.test(e164) ? e164 : "";
}

export function hashSubject(deploymentId, rawContact) {
  const clean = String(rawContact || "").trim();
  if (!clean) return "";
  if (clean.includes("@")) {
    return "0x" + crypto.createHash("sha256").update(`${deploymentId}:contact:${clean.toLowerCase()}`).digest("hex");
  }
  const e164 = normalizeE164Phone(clean);
  if (!e164) return "";
  return "0x" + crypto.createHash("sha256").update(`${deploymentId}:phone:${e164}`).digest("hex");
}

function parseArgs(argv) {
  const out = { phones: [], emails: [], file: "", purpose: "marketing_sms", mode: "whitelist", tz: "" };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--phone" && argv[i + 1]) out.phones.push(argv[++i]);
    else if (a === "--email" && argv[i + 1]) out.emails.push(argv[++i]);
    else if (a === "--file" && argv[i + 1]) out.file = argv[++i];
    else if (a === "--purpose" && argv[i + 1]) out.purpose = argv[++i];
    else if (a === "--mode" && argv[i + 1]) out.mode = argv[++i] === "blacklist" ? "blacklist" : "whitelist";
    else if ((a === "--tz" || a === "--timezone") && argv[i + 1]) out.tz = argv[++i];
  }
  return out;
}

async function main() {
  const endpoint = String(process.env.FTDP_ENDPOINT || DEFAULT_ENDPOINT).replace(/\/+$/, "");
  const deploymentId = String(process.env.FTDP_DEPLOYMENT_ID || "").trim();
  const writeToken = String(process.env.FTDP_WRITE_TOKEN || "").trim();
  const agentKey = String(process.env.FTDP_AGENT_KEY || "").trim();
  if (!/^https:\/\//i.test(endpoint)) {
    throw new Error("FTDP_ENDPOINT must start with https://");
  }
  if (!deploymentId || (!writeToken && !agentKey)) {
    throw new Error("Set FTDP_DEPLOYMENT_ID and FTDP_WRITE_TOKEN (or FTDP_AGENT_KEY).");
  }

  const args = parseArgs(process.argv.slice(2));
  const rawContacts = [...args.phones, ...args.emails];
  if (args.file) {
    const lines = fs.readFileSync(args.file, "utf8").split(/\r?\n/);
    for (const line of lines) {
      const firstCell = line.split(",")[0].trim().replace(/^["']|["']$/g, "");
      if (firstCell && firstCell.toLowerCase() !== "phone" && firstCell.toLowerCase() !== "email") {
        rawContacts.push(firstCell);
      }
    }
  }
  const hashes = Array.from(new Set(rawContacts.map((c) => hashSubject(deploymentId, c)).filter(Boolean)));
  if (hashes.length === 0) {
    throw new Error("No valid E.164 phone numbers or emails provided.");
  }
  if (hashes.length > 500) {
    throw new Error(`Batch has ${hashes.length} unique contacts; max 500 per request.`);
  }

  const headers = { "Content-Type": "application/json" };
  if (writeToken) headers["x-ftdp-write-token"] = writeToken;
  else headers["Authorization"] = `Bearer ${agentKey}`;

  const res = await fetch(`${endpoint}/v1/compliance/check`, {
    method: "POST",
    headers,
    redirect: "error",
    body: JSON.stringify({
      deploymentId,
      mode: args.mode,
      purpose: args.purpose,
      subjectHashes: hashes,
      ...(args.tz ? { quietHoursTimezone: args.tz } : {}),
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`FTDP check failed (HTTP ${res.status}): ${JSON.stringify(data)}`);
  }
  console.log(JSON.stringify(data, null, 2));
  if (Number(data.blockedCount || 0) > 0) process.exitCode = 2;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main().catch((err) => {
    console.error(`[ftdp-tcpa-check] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
