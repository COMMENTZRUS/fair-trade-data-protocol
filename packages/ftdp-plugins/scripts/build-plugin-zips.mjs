/**
 * Packages all FTDP Compliance merchant plugins into downloadable ZIP archives
 * served from `apps/portal/public/downloads/`:
 *   1. ftdp-wordpress-plugin.zip     (installable directly in WP Admin -> Upload Plugin)
 *   2. ftdp-shopify-app.zip          (Shopify App CLI + Theme App Extension + Web Pixel + Webhook server)
 *   3. ftdp-hubspot-connector.zip    (standalone HubSpot sync + custom properties + ftdp-http.mjs)
 *   4. ftdp-klaviyo-connector.zip    (standalone Klaviyo bulk sync + ftdp-http.mjs)
 *   5. ftdp-mailchimp-connector.zip  (standalone Mailchimp upsert sync + ftdp-http.mjs)
 *   6. ftdp-zapier-blueprint.zip     (standalone Zapier Catch Hook / Schedule recipes)
 *   7. ftdp-sendgrid-connector.zip   (standalone SendGrid suppression gate + ftdp-http.mjs)
 *   8. ftdp-twilio-connector.zip     (standalone Twilio TCPA SMS/voice gate + ftdp-http.mjs)
 *   9. ftdp-marketing-connectors.zip (all 6 connectors bundled together)
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pluginsRoot = path.resolve(__dirname, "..");
const outDir = path.resolve(pluginsRoot, "..", "..", "apps", "portal", "public", "downloads");
const PLUGIN_VERSION = "2.1.0";
const WP_PLUGIN_VERSION = "2.1.1";
fs.mkdirSync(outDir, { recursive: true });

// Keep bundled local copy of ftdp-snippet.js in sync for WordPress.org (no remote offloading)
const sdkSnippetSrc = path.resolve(pluginsRoot, "..", "..", "apps", "portal", "public", "sdk", "ftdp-snippet.js");
const wpSnippetDst = path.join(pluginsRoot, "wordpress", "ftdp-compliance", "assets", "ftdp-snippet.js");
if (fs.existsSync(sdkSnippetSrc)) {
  fs.copyFileSync(sdkSnippetSrc, wpSnippetDst);
}

function makeZip(zipName, srcDir, wrapFolder = "", version = PLUGIN_VERSION) {
  const stageDir = path.join(pluginsRoot, ".tmp-zip-" + zipName.replace(/[^a-z0-9]/gi, ""));
  fs.rmSync(stageDir, { recursive: true, force: true });
  const targetDir = wrapFolder ? path.join(stageDir, wrapFolder) : stageDir;
  fs.mkdirSync(targetDir, { recursive: true });
  fs.cpSync(srcDir, targetDir, {
    recursive: true,
    filter: (entryPath) => {
      const base = path.basename(entryPath);
      if (base === "test" || base === "tests" || base === "node_modules" || base === ".git" || base === ".DS_Store") {
        return false;
      }
      if (/\.test\.(?:m?js|cjs|ts)$/i.test(base)) return false;
      if (base === ".env" || (base.startsWith(".env.") && base !== ".env.example")) return false;
      if (/\.(?:pem|key)$/i.test(base)) return false;
      if (/-keypair\.json$/i.test(base) || /^(?:id|ftdp-state|ftdp-pii-vault)\.json$/i.test(base)) return false;
      return true;
    },
  });

  const zipPath = path.join(outDir, zipName);
  fs.rmSync(zipPath, { force: true });

  if (process.platform === "win32") {
    const psScript = `
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$src = '${stageDir.replace(/'/g, "''")}'
$dst = '${zipPath.replace(/'/g, "''")}'
$zip = [System.IO.Compression.ZipFile]::Open($dst, [System.IO.Compression.ZipArchiveMode]::Create)
Get-ChildItem -Path $src -Recurse -File | ForEach-Object {
  $rel = $_.FullName.Substring($src.Length + 1).Replace('\\', '/')
  [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $rel, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
}
$zip.Dispose()
`;
    execFileSync("powershell.exe", ["-NoProfile", "-Command", psScript], { stdio: "inherit" });
  } else {
    execFileSync("zip", ["-rq", zipPath, "."], { cwd: stageDir, stdio: "inherit" });
  }

  fs.rmSync(stageDir, { recursive: true, force: true });
  const versionedName = zipName.replace(/\.zip$/i, `-v${version}.zip`);
  const versionedPath = path.join(outDir, versionedName);
  fs.copyFileSync(zipPath, versionedPath);
  const stat = fs.statSync(zipPath);
  console.log(`Built ${zipName} + ${versionedName} (${stat.size} bytes) -> ${outDir}`);
}

makeZip("ftdp-wordpress-plugin.zip", path.join(pluginsRoot, "wordpress", "ftdp-compliance"), "ftdp-compliance", WP_PLUGIN_VERSION);
makeZip("ftdp-shopify-app.zip", path.join(pluginsRoot, "shopify"), "ftdp-shopify-compliance");

// Build individual standalone plugin ZIPs so each download is named after the actual plugin
for (const name of ["hubspot", "klaviyo", "mailchimp", "sendgrid", "twilio"]) {
  const pkgName = `ftdp-${name}-connector`;
  const stage = path.join(pluginsRoot, `.tmp-${pkgName}`);
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(path.join(stage, "connectors"), { recursive: true });
  fs.copyFileSync(
    path.join(pluginsRoot, "connectors", "ftdp-http.mjs"),
    path.join(stage, "connectors", "ftdp-http.mjs")
  );
  fs.cpSync(path.join(pluginsRoot, "connectors", name), path.join(stage, "connectors", name), {
    recursive: true,
  });
  fs.copyFileSync(path.join(pluginsRoot, "README.md"), path.join(stage, "README.md"));
  makeZip(`${pkgName}.zip`, stage, pkgName);
  fs.rmSync(stage, { recursive: true, force: true });
}

{
  const pkgName = "ftdp-zapier-blueprint";
  const stage = path.join(pluginsRoot, `.tmp-${pkgName}`);
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });
  fs.cpSync(path.join(pluginsRoot, "zapier"), path.join(stage, "zapier"), { recursive: true });
  fs.copyFileSync(path.join(pluginsRoot, "README.md"), path.join(stage, "README.md"));
  makeZip(`${pkgName}.zip`, stage, pkgName);
  fs.rmSync(stage, { recursive: true, force: true });
}

// Bundle HubSpot, Klaviyo, Mailchimp, SendGrid, Twilio & Zapier into one clean ZIP
const connStage = path.join(pluginsRoot, ".tmp-connectors-bundle");
fs.rmSync(connStage, { recursive: true, force: true });
fs.mkdirSync(connStage, { recursive: true });
fs.cpSync(path.join(pluginsRoot, "connectors"), connStage, { recursive: true });
fs.cpSync(path.join(pluginsRoot, "zapier"), path.join(connStage, "zapier"), { recursive: true });
fs.copyFileSync(path.join(pluginsRoot, "README.md"), path.join(connStage, "README.md"));
makeZip("ftdp-marketing-connectors.zip", connStage, "ftdp-marketing-connectors");
fs.rmSync(connStage, { recursive: true, force: true });
