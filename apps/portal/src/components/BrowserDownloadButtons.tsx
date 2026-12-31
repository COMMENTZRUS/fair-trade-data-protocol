import React from "react";
import { DEFAULT_NODE_URL } from "../lib/constants";
import { EXTENSION_VERSION } from "../lib/snippet";

function trackInstallIntent(
  channel: "chrome-store" | "firefox-amo" | "brave-store" | "zip-chrome" | "zip-firefox"
) {
  try {
    const endpoint = `${DEFAULT_NODE_URL.replace(/\/+$/, "")}/v1/metrics/install-intent`;
    const body = JSON.stringify({ channel, version: EXTENSION_VERSION });
    if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      const blob = new Blob([body], { type: "application/json" });
      if (navigator.sendBeacon(endpoint, blob)) return;
    }
    void fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      keepalive: true,
      credentials: "omit",
    }).catch(() => {});
  } catch {
    // Non-blocking best-effort counter
  }
}

/** Official self-hosted full-color browser logo SVGs (zero gradient-ID collisions) */
function ChromeLogo({ size = 22 }: { size?: number }) {
  return (
    <img
      src="/images/browsers/chrome.svg"
      alt=""
      aria-hidden="true"
      width={size}
      height={size}
      style={{ width: size, height: size, display: "block", flexShrink: 0 }}
    />
  );
}

function FirefoxLogo({ size = 22 }: { size?: number }) {
  return (
    <img
      src="/images/browsers/firefox.svg"
      alt=""
      aria-hidden="true"
      width={size}
      height={size}
      style={{ width: size, height: size, display: "block", flexShrink: 0 }}
    />
  );
}

function BraveLogo({ size = 22 }: { size?: number }) {
  return (
    <img
      src="/images/browsers/brave.svg"
      alt=""
      aria-hidden="true"
      width={size}
      height={size}
      style={{ width: size, height: size, display: "block", flexShrink: 0 }}
    />
  );
}

interface BrowserDownloadButtonsProps {
  compact?: boolean;
  title?: string;
}

interface BrowserTarget {
  id: string;
  name: string;
  shortName: string;
  sub: string;
  href: string;
  download?: string;
  external?: boolean;
  accentColor: string;
  accentBg: string;
  Logo: ({ size }: { size?: number }) => JSX.Element;
}

export const CHROME_STORE_URL =
  "https://chromewebstore.google.com/detail/living-history-app/mmdppfbldaimlmajdhfblcbghnfadplf";
export const FIREFOX_STORE_URL =
  "https://addons.mozilla.org/en-US/firefox/addon/living-history-app/";

const BROWSER_TARGETS: BrowserTarget[] = [
  {
    id: "chrome",
    name: "Google Chrome",
    shortName: "Chrome",
    sub: "Chrome Web Store · v3.14.0",
    href: CHROME_STORE_URL,
    external: true,
    accentColor: "#2563eb",
    accentBg: "rgba(37, 99, 235, 0.1)",
    Logo: ChromeLogo,
  },
  {
    id: "firefox",
    name: "Mozilla Firefox",
    shortName: "Firefox",
    sub: "Firefox Add-ons (Desktop & Android 142+) · v3.14.0",
    href: FIREFOX_STORE_URL,
    external: true,
    accentColor: "#ea580c",
    accentBg: "rgba(234, 88, 12, 0.1)",
    Logo: FirefoxLogo,
  },
  {
    id: "brave",
    name: "Brave Browser",
    shortName: "Brave",
    sub: "Chrome Web Store (Brave) · v3.14.0",
    href: CHROME_STORE_URL,
    external: true,
    accentColor: "#dc2626",
    accentBg: "rgba(220, 38, 38, 0.1)",
    Logo: BraveLogo,
  },
];

export function BrowserDownloadButtons({
  compact = false,
  title = "Install Living History App — Official Browser Extension Stores",
}: BrowserDownloadButtonsProps) {
  const [hoveredId, setHoveredId] = React.useState<string | null>(null);

  return (
    <div
      style={{
        background: "linear-gradient(155deg, rgba(14, 52, 74, 0.92), rgba(7, 26, 40, 0.96))",
        border: "1.5px solid rgba(104, 199, 189, 0.48)",
        borderRadius: 18,
        padding: compact ? "14px 16px" : "18px 20px",
        boxShadow: "0 16px 36px rgba(0, 0, 0, 0.34)",
        width: "100%",
      }}
    >
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          marginBottom: compact ? 11 : 14,
        }}
      >
        <div>
          <div
            style={{
              fontWeight: 800,
              fontSize: compact ? "0.94rem" : "1.05rem",
              color: "#ffffff",
              letterSpacing: "-0.01em",
            }}
          >
            {title}
          </div>
          <div style={{ fontSize: "0.78rem", color: "#b6d8e8", marginTop: 2 }}>
            1-click install from Chrome Web Store &amp; Firefox Add-ons · Free · Zero account or wallet required
          </div>
        </div>
        <span
          style={{
            fontSize: "0.7rem",
            fontWeight: 800,
            color: "#061b29",
            background: "#68c7bd",
            padding: "4px 10px",
            borderRadius: 999,
            textTransform: "uppercase",
            letterSpacing: "0.05em",
          }}
        >
          1-Click Install
        </span>
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: compact
            ? "repeat(auto-fit, minmax(min(100%, 220px), 1fr))"
            : "repeat(auto-fit, minmax(min(100%, 250px), 1fr))",
          gap: compact ? 10 : 12,
          width: "100%",
        }}
      >
        {BROWSER_TARGETS.map(({ id, name, shortName, sub, href, download, external, accentColor, accentBg, Logo }) => {
          const isHover = hoveredId === id;
          return (
            <a
              key={id}
              href={href}
              download={!external ? download : undefined}
              target={external ? "_blank" : undefined}
              rel={external ? "noopener noreferrer" : undefined}
              onClick={() =>
                trackInstallIntent(
                  id === "chrome" ? "chrome-store" : id === "firefox" ? "firefox-amo" : "brave-store"
                )
              }
              onMouseEnter={() => setHoveredId(id)}
              onMouseLeave={() => setHoveredId(null)}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 12,
                minWidth: 0,
                padding: compact ? "12px 14px" : "15px 16px",
                borderRadius: 14,
                background: isHover ? "#ffffff" : "#f6fafc",
                border: `2px solid ${isHover ? "#f6b94c" : "rgba(255, 255, 255, 0.9)"}`,
                color: "#071e2f",
                textDecoration: "none",
                boxShadow: isHover
                  ? "0 12px 26px rgba(246, 185, 76, 0.28)"
                  : "0 8px 20px rgba(0, 0, 0, 0.24)",
                transform: isHover ? "translateY(-2px)" : "translateY(0)",
                transition: "transform 0.15s ease, box-shadow 0.15s ease, border-color 0.15s ease, background 0.15s ease",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0, flex: 1 }}>
                <span
                  style={{
                    width: compact ? 40 : 44,
                    height: compact ? 40 : 44,
                    borderRadius: 12,
                    background: accentBg,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                  }}
                >
                  <Logo size={compact ? 28 : 32} />
                </span>
                <div style={{ minWidth: 0, textAlign: "left", overflow: "hidden" }}>
                  <div
                    style={{
                      fontWeight: 900,
                      fontSize: compact ? "0.94rem" : "1.02rem",
                      lineHeight: 1.15,
                      color: "#071e2f",
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                    }}
                  >
                    {compact ? shortName : name}
                  </div>
                  <div
                    style={{
                      fontSize: "0.75rem",
                      fontWeight: 600,
                      color: "#3d5a6e",
                      marginTop: 3,
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                    }}
                  >
                    {sub}
                  </div>
                </div>
              </div>
              <span
                style={{
                  fontSize: "0.75rem",
                  fontWeight: 900,
                  color: "#071e2f",
                  background: isHover ? "#f6b94c" : "#fde68a",
                  border: `1px solid ${isHover ? "#e59a24" : "rgba(229, 154, 36, 0.4)"}`,
                  padding: "5px 10px",
                  borderRadius: 999,
                  flexShrink: 0,
                  boxShadow: `0 0 0 1px ${accentColor}14`,
                }}
              >
                {external ? "Install ↗" : "Get ↓"}
              </span>
            </a>
          );
        })}
      </div>

      <details style={{ marginTop: 10, fontSize: "0.76rem", color: "#b6d8e8" }}>
        <summary style={{ cursor: "pointer", fontWeight: 700, color: "#9ae8df", userSelect: "none" }}>
          Manual / developer ZIP install guide (Chrome, Brave &amp; Firefox)
        </summary>
        <div style={{ marginTop: 8, lineHeight: 1.55, color: "#cce2ee" }}>
          All three browsers install in 1 click directly from the official{" "}
          <a
            href={CHROME_STORE_URL}
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: "#9ae8df", textDecoration: "underline" }}
          >
            Chrome Web Store
          </a>{" "}
          (Chrome &amp; Brave) and{" "}
          <a
            href={FIREFOX_STORE_URL}
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: "#9ae8df", textDecoration: "underline" }}
          >
            Firefox Add-ons Store
          </a>
          . For developers who prefer manual loading:
          <br />
          <strong>Chrome / Brave:</strong> Download the{" "}
          <a
            href="/downloads/living-history-app-v3.14.0-chrome-brave.zip"
            download="living-history-app-v3.14.0-chrome-brave.zip"
            onClick={() => trackInstallIntent("zip-chrome")}
            style={{ color: "#9ae8df", textDecoration: "underline" }}
          >
            Chrome/Brave ZIP (v3.14.0)
          </a>{" "}
          → unzip → open <code>chrome://extensions</code> (or <code>brave://extensions</code>) → toggle{" "}
          <strong>Developer mode</strong> ON → click <strong>Load unpacked</strong>.
          <br />
          <strong>Firefox:</strong> Download the{" "}
          <a
            href="/downloads/living-history-app-v3.14.0-firefox.zip"
            download="living-history-app-v3.14.0-firefox.zip"
            onClick={() => trackInstallIntent("zip-firefox")}
            style={{ color: "#9ae8df", textDecoration: "underline" }}
          >
            Firefox ZIP (v3.14.0)
          </a>{" "}
          → open <code>about:debugging#/runtime/this-firefox</code> → click{" "}
          <strong>Load Temporary Add-on…</strong> and select <code>manifest.json</code>.
        </div>
      </details>
    </div>
  );
}
