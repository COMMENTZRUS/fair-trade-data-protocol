const fs = require("fs");
const path = require("path");

const esmDir = path.resolve(__dirname, "..", "dist", "esm");
fs.mkdirSync(esmDir, { recursive: true });
fs.writeFileSync(path.join(esmDir, "package.json"), JSON.stringify({ type: "module" }, null, 2) + "\n", "utf8");

for (const file of fs.readdirSync(esmDir)) {
  if (!file.endsWith(".js")) continue;
  const full = path.join(esmDir, file);
  let src = fs.readFileSync(full, "utf8");
  src = src.replace(/(from\s+["']\.\/[^"']+?)(["'])/g, (_, prefix, quote) =>
    prefix.endsWith(".js") ? `${prefix}${quote}` : `${prefix}.js${quote}`
  );
  src = src.replace(/(export\s+(?:\*|\{[^}]*\})\s+from\s+["']\.\/[^"']+?)(["'])/g, (_, prefix, quote) =>
    prefix.endsWith(".js") ? `${prefix}${quote}` : `${prefix}.js${quote}`
  );
  fs.writeFileSync(full, src, "utf8");
}
console.log("Finalized @ftdp/da-anchor ESM build ->", esmDir);
