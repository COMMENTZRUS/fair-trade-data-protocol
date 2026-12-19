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
}

const BROWSER_TARGETS = [
  {
    id: "chrome",
    name: "Chrome",
    sub: "Chromium MV3 (.zip)",
    href: "/downloads/fair-trade-data-passport-chrome-brave.zip",
    download: "fair-trade-data-passport-chrome-brave.zip",
    accentBorder: "rgba(66, 133, 244, 0.5)",
    Logo: ChromeLogo,
  },
  {
    id: "firefox",
    name: "Mozilla Firefox",
    sub: "Gecko MV3 (.zip)",
    href: "/downloads/fair-trade-data-passport-firefox.zip",
    download: "fair-trade-data-passport-firefox.zip",
    accentBorder: "rgba(255, 113, 57, 0.55)",
    Logo: FirefoxLogo,
  },
  {
    id: "brave",
    name: "Brave",
    sub: "Chromium MV3 (.zip)",
    href: "/downloads/fair-trade-data-passport-chrome-brave.zip",
    download: "fair-trade-data-passport-chrome-brave.zip",
    accentBorder: "rgba(251, 84, 43, 0.55)",
    Logo: BraveLogo,
  },
] as const;

export function BrowserDownloadButtons({ compact = false }: BrowserDownloadButtonsProps) {
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: compact
          ? "repeat(auto-fit, minmax(150px, 1fr))"
          : "repeat(auto-fit, minmax(170px, 1fr))",
        gap: 10,
        width: "100%",
      }}
    >
      {BROWSER_TARGETS.map(({ id, name, sub, href, download, accentBorder, Logo }) => (
        <a
          key={id}
          href={href}
          download={download}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            padding: compact ? "9px 12px" : "11px 14px",
            borderRadius: 12,
            background: "rgba(7, 25, 39, 0.85)",
            border: `1px solid ${accentBorder}`,
            color: "#ffffff",
            textDecoration: "none",
            boxShadow: "0 6px 18px rgba(0, 0, 0, 0.22)",
            transition: "transform 0.14s ease, border-color 0.14s ease, background 0.14s ease",
          }}
        >
          <Logo size={compact ? 22 : 26} />
          <div style={{ minWidth: 0, textAlign: "left" }}>
            <div
              style={{
                fontWeight: 800,
                fontSize: compact ? "0.82rem" : "0.88rem",
                lineHeight: 1.2,
                color: "#ffffff",
                whiteSpace: "nowrap",
              }}
            >
              ⬇ {name}
            </div>
            <div
              style={{
                fontSize: "0.69rem",
                color: "#9ec0d4",
                marginTop: 2,
                whiteSpace: "nowrap",
              }}
            >
              {sub}
            </div>
          </div>
        </a>
      ))}
    </div>
  );
}
