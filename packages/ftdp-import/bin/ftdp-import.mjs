#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { parseServerLogStreamToZeroPiiRows } from "../src/parser.mjs";

const DEFAULT_NODE = "https://ftdp-node-production.up.railway.app";
const MAX_RESPONSE_BYTES = 262_144;

async function readBoundedResponseText(res, maxBytes = MAX_RESPONSE_BYTES) {
  const declaredLen = Number(res.headers.get("content-length") || "0");
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`FTDP response exceeded ${maxBytes} byte limit`);
  }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`FTDP response exceeded ${maxBytes} byte limit`);
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8").decode(combined);
}

function parseArgs(argv) {
  const out = {
    file: "",
    format: "auto",
    deployment: process.env.FTDP_DEPLOYMENT_ID || "",
    node: process.env.FTDP_NODE_URL || DEFAULT_NODE,
    token: process.env.FTDP_TOKEN || process.env.FTDP_API_KEY || "",
    usedArgvToken: false,
    allowUnsalted: false,
    maxRows: 5000,
    dryRun: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--file" || a === "-f") out.file = argv[++i] || "";
    else if (a === "--format") out.format = argv[++i] || "auto";
    else if (a === "--deployment" || a === "-d") out.deployment = argv[++i] || "";
    else if (a === "--node" || a === "-n") out.node = argv[++i] || DEFAULT_NODE;
    else if (a === "--token" || a === "-t") {
      out.token = argv[++i] || "";
      out.usedArgvToken = true;
    } else if (a === "--max-rows") {
      const parsedMax = Number(argv[++i]);
      out.maxRows = Number.isInteger(parsedMax) && parsedMax > 0 ? parsedMax : NaN;
    } else if (a === "--allow-unsalted") out.allowUnsalted = true;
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
      --max-rows <n>        Maximum sanitized rows to emit (default: 5000)
      --allow-unsalted      Allow unkeyed SHA-256 fallback when FTDP_IMPORT_SALT is unset (NOT recommended for raw IPv4 logs)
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
  if (!Number.isInteger(args.maxRows) || args.maxRows <= 0) {
    console.error("Error: --max-rows must be a positive integer.");
    process.exit(1);
  }

  const absPath = path.resolve(process.cwd(), args.file);
  let stat;
  try {
    stat = fs.statSync(absPath);
  } catch {
    console.error(`Error: log file not found: ${absPath}`);
    process.exit(1);
  }
  if (!stat.isFile()) {
    console.error(`Error: path is not a regular file: ${absPath}`);
    process.exit(1);
  }

  const salt = (process.env.FTDP_IMPORT_SALT || "").trim();
  if (!salt && !args.allowUnsalted && !args.dryRun) {
    console.error(
      "Error: FTDP_IMPORT_SALT is required for live upload to prevent rainbow-table reversal of IPv4 visitor hashes. Set FTDP_IMPORT_SALT or pass --allow-unsalted explicitly."
    );
    process.exit(1);
  }

  if (args.usedArgvToken) {
    console.warn(
      "Warning: passing --token on the command line may expose it in shell history and process listings; prefer the FTDP_TOKEN environment variable."
    );
  }

  const rl = readline.createInterface({
    input: fs.createReadStream(absPath, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });
  const { rows, stats } = await parseServerLogStreamToZeroPiiRows(rl, {
    deploymentId: args.deployment,
    format: args.format,
    maxRows: args.maxRows,
    hmacKey: salt,
    allowUnsalted: args.allowUnsalted || args.dryRun,
  });

  if (stats.truncated) {
    console.warn(
      `[ftdp-import] WARNING: Output was capped at maxRows=${args.maxRows}. Pass --max-rows <n> to import more rows.`
    );
  }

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
  let parsedNodeUrl;
  try {
    parsedNodeUrl = new URL(base);
  } catch {
    console.error("Error: invalid --node URL.");
    process.exit(1);
  }
  if (parsedNodeUrl.username || parsedNodeUrl.password || parsedNodeUrl.search || parsedNodeUrl.hash) {
    console.error("Error: --node URL must not contain credentials, query parameters, or fragments.");
    process.exit(1);
  }
  const isLocal =
    parsedNodeUrl.hostname === "localhost" ||
    parsedNodeUrl.hostname === "127.0.0.1" ||
    parsedNodeUrl.hostname === "[::1]";
  if (parsedNodeUrl.protocol !== "https:" && !isLocal) {
    console.error("Error: --node must use https:// for non-localhost endpoints to protect your token in transit.");
    process.exit(1);
  }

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
      // ftdp-node /import/historical accepts sourceFormat in {"ga4","plausible","shopify","csv"}; normalized log rows use "csv".
      body: JSON.stringify({ sourceFormat: "csv", logFormat: args.format, rows: batch }),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    const rawBody = await readBoundedResponseText(res);
    let json = {};
    try {
      json = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      json = { raw: rawBody.slice(0, 200) };
    }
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
