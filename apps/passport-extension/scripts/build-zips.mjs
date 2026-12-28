/**
 * Packages Living History App (Fair Trade Data Protocol) into store-ready ZIP archives:
 *   1. living-history-app-chrome-brave.zip (Chrome Web Store & Brave — strict Chromium MV3)
 *   2. living-history-app-firefox.zip      (Mozilla Add-ons / AMO — strict Gecko MV3)
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extRoot = path.resolve(__dirname, "..");
const outDir = path.resolve(extRoot, "..", "portal", "public", "downloads");
const baseManifest = JSON.parse(fs.readFileSync(path.join(extRoot, "manifest.json"), "utf8"));

fs.mkdirSync(outDir, { recursive: true });

// 1. Strict Chromium MV3 manifest (Chrome Web Store & Brave — native Side Panel, no Firefox keys)
const chromiumManifest = {
  manifest_version: 3,
  name: baseManifest.name,
  short_name: baseManifest.short_name,
  version: baseManifest.version,
  description: baseManifest.description,
  permissions: baseManifest.permissions,
  host_permissions: baseManifest.host_permissions,
  optional_host_permissions: baseManifest.optional_host_permissions || [],
  content_scripts: baseManifest.content_scripts,
  background: {
    service_worker: "src/background.js",
    type: "module",
  },
  action: baseManifest.action,
  side_panel: baseManifest.side_panel,
  commands: baseManifest.commands,
  icons: baseManifest.icons,
};

// 2. Strict Firefox AMO MV3 manifest (native sidebar_action — strips Chromium-only `sidePanel` & `side_panel`)
const firefoxManifest = {
  manifest_version: 3,
  name: baseManifest.name,
  short_name: baseManifest.short_name,
  version: baseManifest.version,
  description: baseManifest.description,
  permissions: (baseManifest.permissions || []).filter((p) => p !== "sidePanel"),
  host_permissions: baseManifest.host_permissions,
  optional_host_permissions: baseManifest.optional_host_permissions || [],
  content_scripts: baseManifest.content_scripts,
  background: {
    scripts: ["src/background.js"],
    type: "module",
  },
  action: baseManifest.action,
  sidebar_action: baseManifest.sidebar_action,
  commands: {
    _execute_sidebar_action: {
      suggested_key: baseManifest.commands?._execute_action?.suggested_key || {
        default: "Alt+X",
        mac: "Alt+X",
      },
      description:
        baseManifest.commands?._execute_action?.description ||
        "Toggle Living History sidebar",
    },
  },
  icons: baseManifest.icons,
  browser_specific_settings: baseManifest.browser_specific_settings,
};

function buildZip(zipFileName, manifestObj) {
  const stageDir = path.join(extRoot, ".tmp-stage-" + zipFileName.replace(/[^a-z0-9]/gi, ""));
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });

  const copyEntries = ["popup.html", "popup.css", "popup.js", "src", "icons"];
  for (const entry of copyEntries) {
    const src = path.join(extRoot, entry);
    const dst = path.join(stageDir, entry);
    fs.cpSync(src, dst, { recursive: true });
  }
  fs.writeFileSync(path.join(stageDir, "manifest.json"), JSON.stringify(manifestObj, null, 2) + "\n", "utf8");

  const zipPath = path.join(outDir, zipFileName);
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
  console.log(`Built ${zipFileName} (${stat.size} bytes) -> ${zipPath}`);
}

const ver = String(baseManifest.version || "0.0.0").trim();
// Versioned downloads (primary, cache-busted filenames)
buildZip(`living-history-app-v${ver}-chrome-brave.zip`, chromiumManifest);
buildZip(`living-history-app-v${ver}-firefox.zip`, firefoxManifest);
buildZip(`fair-trade-data-passport-v${ver}-chrome-brave.zip`, chromiumManifest);
buildZip(`fair-trade-data-passport-v${ver}-firefox.zip`, firefoxManifest);
// Unversioned canonical aliases (preserve existing external links)
buildZip("living-history-app-chrome-brave.zip", chromiumManifest);
buildZip("living-history-app-firefox.zip", firefoxManifest);
buildZip("fair-trade-data-passport-chrome-brave.zip", chromiumManifest);
buildZip("fair-trade-data-passport-firefox.zip", firefoxManifest);
buildZip("fair-trade-data-passport-extension.zip", chromiumManifest);
