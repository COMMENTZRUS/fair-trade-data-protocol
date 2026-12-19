#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseServerLogsToZeroPiiRows } from "../src/parser.mjs";

const DEFAULT_NODE = "https://ftdp-node-production.up.railway.app";

function parseArgs(argv) {
  const out = {
    file: "",
    format: "auto",
    deployment: process.env.FTDP_DEPLOYMENT_ID || "",
    node: process.env.FTDP_NODE_URL || DEFAULT_NODE,
    token: process.env.FTDP_TOKEN || process.env.FTDP_API_KEY || "",
    dryRun: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--file" || a === "-f") out.file = argv[++i] || "";
    else if (a === "--format") out.format = argv[++i] || "auto";
    else if (a === "--deployment" || a === "-d") out.deployment = argv[++i] || "";
    else if (a === "--node" || a === "-n") out.node = argv[++i] || DEFAULT_NODE;
    else if (a === "--token" || a === "-t") out.token = argv[++i] || "";
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "--help" || a === "-h") out.help = true;
  }
  return out;
}

function printHelp() {
  console.log(`
@ftdp/import — 1-Command Zero-PII Server Log Importer for Fair Trade Data Protocol

Usage:
  npx @ftdp/import --file <path> --deployment <0x...> --token <JWT_OR_API_KEY> [options]

Options:
  -f, --file <path>         Path to Nginx access.log, Cloudflare JSONL, or Vercel JSONL file
      --format <fmt>        auto | nginx | cloudflare | vercel (default: auto)
  -d, --deployment <id>     Your FTDP deploymentId (or set FTDP_DEPLOYMENT_ID)
  -t, --token <token>       Your FTDP Bearer JWT or x-ftdp-api-key (or set FTDP_TOKEN)
  -n, --node <url>          FTDP Node URL (default: ${DEFAULT_NODE})
      --dry-run             Shred & preview locally without uploading anything
  -h, --help                Show this help text
`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.file || !args.deployment) {
    printHelp();
    process.exit(args.help ? 0 : 1);
  }

  const absPath = path.resolve(process.cwd(), args.file);
  if (!fs.existsSync(absPath)) {
    console.error(`Error: log file not found: ${absPath}`);
    process.exit(1);
  }

  const rawText = fs.readFileSync(absPath, "utf8");
  const { rows, stats } = parseServerLogsToZeroPiiRows(rawText, {
    deploymentId: args.deployment,
    format: args.format,
  });

  console.log("Local Privacy Firewall Summary (0 bytes raw PII leave this server):");
  console.log(JSON.stringify(stats, null, 2));

  if (args.dryRun) {
    console.log("\nDry-run preview (first 3 sanitized rows):");
    console.log(JSON.stringify(rows.slice(0, 3), null, 2));
    return;
  }

  if (!args.token) {
    console.error("Error: --token (or FTDP_TOKEN env var) is required for live upload. Use --dry-run to preview locally.");
    process.exit(1);
  }

  const base = args.node.replace(/\/+$/, "");
  const endpoint = `${base}/api/v1/deployments/${encodeURIComponent(args.deployment)}/import/historical`;
  const headers = { "Content-Type": "application/json" };
  if (args.token.split(".").length === 3) {
    headers.Authorization = `Bearer ${args.token}`;
  } else {
    headers["x-ftdp-api-key"] = args.token;
  }

  const CHUNK = 400;
  let totalImported = 0;
  let totalSkipped = 0;
  let latestMerkleRoot = "";

  for (let i = 0; i < rows.length; i += CHUNK) {
    const batch = rows.slice(i, i + CHUNK);
    const res = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({ sourceFormat: "csv", rows: batch }),
    });
    const json = await res.json();
    if (!res.ok) {
      console.error(`Batch ${i / CHUNK + 1} failed (HTTP ${res.status}):`, json);
      process.exit(1);
    }
    totalImported += json.importedCount || 0;
    totalSkipped += json.skippedDuplicates || 0;
    latestMerkleRoot = json.merkleRoot || latestMerkleRoot;
  }

  console.log(`\nDone! Imported ${totalImported} zero-PII rows (${totalSkipped} duplicates skipped).`);
  if (latestMerkleRoot) console.log(`Updated Consent Merkle Root: ${latestMerkleRoot}`);
}

main().catch((err) => {
  console.error("Fatal error:", err instanceof Error ? err.message : err);
  process.exit(1);
});
