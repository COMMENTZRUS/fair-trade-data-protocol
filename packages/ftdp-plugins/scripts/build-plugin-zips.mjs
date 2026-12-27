/**
 * Packages all FTDP Compliance merchant plugins into downloadable ZIP archives
 * served from `apps/portal/public/downloads/`:
 *   1. ftdp-wordpress-plugin.zip     (installable directly in WP Admin -> Upload Plugin)
 *   2. ftdp-shopify-app.zip          (Shopify App CLI + Theme App Extension + Web Pixel + Webhook server)
 *   3. ftdp-marketing-connectors.zip (HubSpot, Klaviyo, Mailchimp, Zapier, SendGrid, Twilio)
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pluginsRoot = path.resolve(__dirname, "..");
const outDir = path.resolve(pluginsRoot, "..", "..", "apps", "portal", "public", "downloads");
fs.mkdirSync(outDir, { recursive: true });

function makeZip(zipName, srcDir, wrapFolder = "") {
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
  const stat = fs.statSync(zipPath);
  console.log(`Built ${zipName} (${stat.size} bytes) -> ${zipPath}`);
}

makeZip("ftdp-wordpress-plugin.zip", path.join(pluginsRoot, "wordpress", "ftdp-compliance"), "ftdp-compliance");
makeZip("ftdp-shopify-app.zip", path.join(pluginsRoot, "shopify"), "ftdp-shopify-compliance");

// Bundle HubSpot, Klaviyo, Mailchimp, SendGrid, Twilio & Zapier into one clean ZIP
const connStage = path.join(pluginsRoot, ".tmp-connectors-bundle");
fs.rmSync(connStage, { recursive: true, force: true });
fs.mkdirSync(connStage, { recursive: true });
fs.cpSync(path.join(pluginsRoot, "connectors"), connStage, { recursive: true });
fs.cpSync(path.join(pluginsRoot, "zapier"), path.join(connStage, "zapier"), { recursive: true });
fs.copyFileSync(path.join(pluginsRoot, "README.md"), path.join(connStage, "README.md"));
makeZip("ftdp-marketing-connectors.zip", connStage, "ftdp-marketing-connectors");
fs.rmSync(connStage, { recursive: true, force: true });
