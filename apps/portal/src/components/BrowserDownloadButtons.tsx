import React from "react";

/** Crisp inline SVG logo for Google Chrome */
function ChromeLogo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" style={{ flexShrink: 0 }}>
      <circle cx="24" cy="24" r="22" fill="#FFFFFF" />
      <path fill="#EA4335" d="M24 2C15.7 2 8.5 6.6 4.8 13.4l8.8 15.2A10.5 10.5 0 0 1 24 13.5h20.4C41.2 6.6 33.3 2 24 2z" />
      <path fill="#FBBC05" d="M44.4 13.5H24a10.5 10.5 0 0 1 9.1 15.7L24 46c12.1 0 22-9.8 22-22 0-3.8-.9-7.3-1.6-10.5z" />
      <path fill="#34A853" d="M24 46l9.1-15.8A10.5 10.5 0 0 1 13.6 28.6L4.8 13.4A21.9 21.9 0 0 0 2 24c0 12.2 9.8 22 22 22z" />
      <circle cx="24" cy="24" r="10.2" fill="#FFFFFF" />
      <circle cx="24" cy="24" r="7.8" fill="#4285F4" />
    </svg>
  );
}

/** Crisp inline SVG logo for Mozilla Firefox */
function FirefoxLogo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" style={{ flexShrink: 0 }}>
      <defs>
        <linearGradient id="ffOuter" x1="10%" y1="15%" x2="90%" y2="85%">
          <stop offset="0%" stopColor="#FFBD4F" />
          <stop offset="48%" stopColor="#FF7139" />
          <stop offset="100%" stopColor="#E62157" />
        </linearGradient>
        <radialGradient id="ffGlobe" cx="45%" cy="40%" r="55%">
          <stop offset="0%" stopColor="#7C5CFF" />
          <stop offset="65%" stopColor="#3B42D6" />
          <stop offset="100%" stopColor="#20166B" />
        </radialGradient>
      </defs>
      <circle cx="24" cy="24" r="22" fill="url(#ffOuter)" />
      <circle cx="24.5" cy="25.5" r="12.5" fill="url(#ffGlobe)" />
      <path
        fill="#FF980E"
        d="M35.5 12.2c-2.6-3-6.6-5.2-11.5-5.2-3.4 0-6.2 1.2-8.2 3.1 2.7-.6 5.6.3 7.5 2.4-2.8-.5-5.6.8-7.1 3.2-1.8 2.9-1.4 7 .8 9.8 2.1 2.7 5.7 4 9.1 3.3 4.3-.9 7.3-4.6 7.5-9.1.1-2.8-.8-5.3-2.5-7.2 1.6.1 3.1.9 4.4 1.9v-2.2z"
      />
      <path
        fill="#FFE26A"
        d="M12.2 15.8C9.8 19.6 9.6 25 12 29.8c3.1 6.2 10.6 9.3 17.5 7.4 4.1-1.1 7.4-3.9 9.2-7.6-2.5 2.4-5.9 3.7-9.6 3.4-6.2-.5-11.1-5.4-11.5-11.5-.2-2.2.3-4.3 1.2-6-2.5-.6-4.9-.5-6.6.3z"
      />
    </svg>
  );
}

/** Crisp inline SVG logo for Brave Browser */
function BraveLogo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" style={{ flexShrink: 0 }}>
      <defs>
        <linearGradient id="braveGrad" x1="50%" y1="0%" x2="50%" y2="100%">
          <stop offset="0%" stopColor="#FB542B" />
          <stop offset="100%" stopColor="#D92D1A" />
        </linearGradient>
      </defs>
      <path
        fill="url(#braveGrad)"
        d="M24 3L9 8.5 6 19.5l4.2 14.2L24 45l13.8-11.3L42 19.5 39 8.5 24 3z"
      />
      <path
        fill="#FFFFFF"
        d="M24 10.2l-8.6 4.2 2.4 6.2 4 1.4-2.6 4.2 4.8 4.4 4.8-4.4-2.6-4.2 4-1.4 2.4-6.2L24 10.2zm-4.5 7.5l2.7 1.1-1.6 1.5-1.1-2.6zm9 0l-1.1 2.6-1.6-1.5 2.7-1.1zM24 34.4l-5.5-4.8 2.2-1.2 3.3 2.7 3.3-2.7 2.2 1.2L24 34.4z"
      />
    </svg>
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
    sub: "Chrome Web Store · v3.4.0",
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
    sub: "Firefox Add-ons Store · v3.4.0",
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
    sub: "Chrome Web Store (Brave) · v3.4.0",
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
            href="/downloads/living-history-app-chrome-brave.zip"
            download="living-history-app-v3.4.0-chrome-brave.zip"
            style={{ color: "#9ae8df", textDecoration: "underline" }}
          >
            Chrome/Brave ZIP
          </a>{" "}
          → unzip → open <code>chrome://extensions</code> (or <code>brave://extensions</code>) → toggle{" "}
          <strong>Developer mode</strong> ON → click <strong>Load unpacked</strong>.
          <br />
          <strong>Firefox:</strong> Download the{" "}
          <a
            href="/downloads/living-history-app-firefox.zip"
            download="living-history-app-v3.4.0-firefox.zip"
            style={{ color: "#9ae8df", textDecoration: "underline" }}
          >
            Firefox ZIP
          </a>{" "}
          → open <code>about:debugging#/runtime/this-firefox</code> → click{" "}
          <strong>Load Temporary Add-on…</strong> and select <code>manifest.json</code>.
        </div>
      </details>
    </div>
  );
}
