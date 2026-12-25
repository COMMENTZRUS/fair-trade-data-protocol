const fs = require("fs");
const path = require("path");

const sdkDir = path.resolve(__dirname, "..");
const buildDir = path.resolve(sdkDir, "../contracts/build");
const outPath = path.join(sdkDir, "src/abis.ts");

const CONTRACTS = [
  ["MARKET_COMPILED_ABI", "Market"],
  ["ACCESS_PERMISSIONS_COMPILED_ABI", "AccessPermissions"],
  ["CLIENT_CONFIG_COMPILED_ABI", "ClientConfigManager"],
  ["DATA_UNION_FACTORY_COMPILED_ABI", "DataUnionFactory"],
  ["ADMIN_SPLITTER_COMPILED_ABI", "FtdpAdminSplitter"],
  ["ERC20_SPLITTER_COMPILED_ABI", "FtdpERC20Splitter"],
  ["PRIVATE_UNION_REGISTRY_COMPILED_ABI", "PrivateDataUnionRegistry"],
  ["DATA_CLEAN_ROOM_ESCROW_COMPILED_ABI", "DataCleanRoomEscrow"],
  ["RISC_ZERO_UNION_SETTLEMENT_COMPILED_ABI", "RiscZeroUnionSettlement"],
];

if (!fs.existsSync(buildDir)) {
  if (fs.existsSync(outPath)) {
    console.log("contracts/build not present; retaining existing sdk/src/abis.ts");
    process.exit(0);
  }
  console.error("Missing contracts/build and sdk/src/abis.ts — run `npm run compile:solc --prefix contracts` first.");
  process.exit(1);
}

const lines = [
  "// Auto-generated from @ftdp/contracts compiled artifacts by sdk/scripts/sync-abis.js.",
  "// Do not edit by hand; re-run `npm run sync:abis --prefix sdk` after contract changes.",
  "",
];

for (const [exportName, contractName] of CONTRACTS) {
  const artifactPath = path.join(buildDir, `${contractName}.json`);
  if (!fs.existsSync(artifactPath)) {
    console.error(`Missing compiled artifact: ${artifactPath}`);
    process.exit(1);
  }
  const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf8"));
  lines.push(`export const ${exportName} = ${JSON.stringify(artifact.abi, null, 2)} as const;`);
  lines.push("");
}

lines.push("export const FTDP_SLS_V2_ABIS = {");
lines.push("  Market: MARKET_COMPILED_ABI,");
lines.push("  AccessPermissions: ACCESS_PERMISSIONS_COMPILED_ABI,");
lines.push("  ClientConfigManager: CLIENT_CONFIG_COMPILED_ABI,");
lines.push("} as const;");
lines.push("");

fs.writeFileSync(outPath, lines.join("\n"), "utf8");
console.log(`Synced compiled FTDP SLS v2 + Splitter ABIs -> ${outPath}`);
