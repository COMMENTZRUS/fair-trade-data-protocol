const fs = require("fs");
const path = require("path");

const distDir = path.resolve(__dirname, "../dist");
const esmDir = path.resolve(distDir, "esm");
fs.mkdirSync(esmDir, { recursive: true });
fs.writeFileSync(path.join(esmDir, "package.json"), JSON.stringify({ type: "module" }, null, 2) + "\n", "utf8");

function rewriteRelativeSpecifiers(src) {
  return src.replace(
    /(\b(?:import|export)\b[^"']*?\bfrom\s*["'])(\.\.?\/[^"']+?)(["'])/g,
    (match, pre, spec, post) => (spec.endsWith(".js") || spec.endsWith(".json") ? match : `${pre}${spec}.js${post}`)
  );
}

function processDir(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      processDir(fullPath);
    } else if (entry.name.endsWith(".js")) {
      const src = fs.readFileSync(fullPath, "utf8");
      const rewritten = rewriteRelativeSpecifiers(src);
      if (rewritten !== src) {
        fs.writeFileSync(fullPath, rewritten, "utf8");
      }
    }
  }
}

processDir(esmDir);
for (const entry of fs.readdirSync(distDir, { withFileTypes: true })) {
  if (!entry.isFile() || !entry.name.endsWith(".d.ts")) continue;
  const dts = fs.readFileSync(path.join(distDir, entry.name), "utf8");
  fs.writeFileSync(path.join(esmDir, entry.name), rewriteRelativeSpecifiers(dts), "utf8");
}
console.log(`Finalized ESM build & declarations -> ${esmDir}`);
