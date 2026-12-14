const fs = require("fs");
const path = require("path");

const esmDir = path.resolve(__dirname, "../dist/esm");
fs.mkdirSync(esmDir, { recursive: true });
fs.writeFileSync(path.join(esmDir, "package.json"), JSON.stringify({ type: "module" }, null, 2) + "\n", "utf8");

function rewriteRelativeSpecifiers(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      rewriteRelativeSpecifiers(fullPath);
    } else if (entry.name.endsWith(".js")) {
      const src = fs.readFileSync(fullPath, "utf8");
      const rewritten = src.replace(
        /(\b(?:import|export)\b[^"']*?\bfrom\s*["'])(\.\.?\/[^"']+?)(["'])/g,
        (match, pre, spec, post) => (spec.endsWith(".js") || spec.endsWith(".json") ? match : `${pre}${spec}.js${post}`)
      );
      if (rewritten !== src) {
        fs.writeFileSync(fullPath, rewritten, "utf8");
      }
    }
  }
}

rewriteRelativeSpecifiers(esmDir);
console.log(`Finalized ESM build -> ${esmDir}`);
