const fs = require("fs");
const path = require("path");

const distDir = path.resolve(__dirname, "..", "dist");
const esmDir = path.resolve(distDir, "esm");
fs.mkdirSync(esmDir, { recursive: true });
fs.writeFileSync(path.join(esmDir, "package.json"), JSON.stringify({ type: "module" }, null, 2) + "\n", "utf8");

function rewriteRelativeSpecifiers(src) {
  let out = src.replace(/(\bfrom\s+["'](?:\.\.?\/)[^"']+?)(["'])/g, (_, prefix, quote) =>
    prefix.endsWith(".js") ? `${prefix}${quote}` : `${prefix}.js${quote}`
  );
  out = out.replace(/(\bexport\s+(?:\*|\{[^}]*\})\s+from\s+["'](?:\.\.?\/)[^"']+?)(["'])/g, (_, prefix, quote) =>
    prefix.endsWith(".js") ? `${prefix}${quote}` : `${prefix}.js${quote}`
  );
  return out;
}

for (const file of fs.readdirSync(esmDir)) {
  if (!file.endsWith(".js")) continue;
  const full = path.join(esmDir, file);
  fs.writeFileSync(full, rewriteRelativeSpecifiers(fs.readFileSync(full, "utf8")), "utf8");
}

// Mirror `.d.ts` declarations as `.d.mts` into dist/esm for moduleResolution: "node16"/"nodenext"
for (const file of fs.readdirSync(distDir)) {
  if (!file.endsWith(".d.ts")) continue;
  const dts = fs.readFileSync(path.join(distDir, file), "utf8");
  const esmDts = rewriteRelativeSpecifiers(dts);
  fs.writeFileSync(path.join(esmDir, file), esmDts, "utf8");
}
console.log("Finalized @ftdp/da-anchor ESM build & declarations ->", esmDir);
