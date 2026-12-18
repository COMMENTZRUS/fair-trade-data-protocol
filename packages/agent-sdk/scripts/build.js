const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const pkgDir = path.resolve(__dirname, "..");
const tscCandidates = [
  path.join(pkgDir, "node_modules", "typescript", "bin", "tsc"),
  path.resolve(pkgDir, "..", "..", "node_modules", "typescript", "bin", "tsc"),
  path.resolve(pkgDir, "..", "..", "node", "node_modules", "typescript", "bin", "tsc"),
  path.resolve(pkgDir, "..", "..", "sdk", "node_modules", "typescript", "bin", "tsc"),
];
const tscBin = tscCandidates.find((p) => fs.existsSync(p));
if (!tscBin) {
  throw new Error("TypeScript compiler (tsc) not found. Run npm install first.");
}

execFileSync(process.execPath, [tscBin, "-p", path.join(pkgDir, "tsconfig.json")], { stdio: "inherit" });
execFileSync(process.execPath, [tscBin, "-p", path.join(pkgDir, "tsconfig.esm.json")], { stdio: "inherit" });
require("./finalize-esm.js");
