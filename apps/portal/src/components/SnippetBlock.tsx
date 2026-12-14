import React, { useState } from "react";
import { PLATFORM_INSTALL_GUIDES } from "../lib/snippet";
import { PlatformGuide } from "../lib/types";

interface SnippetBlockProps {
  code: string;
  copyLabel?: string;
  title?: string;
  subtitle?: string;
  showPlatformGuides?: boolean;
  detailedGuides?: boolean;
  onCopy: (label: string, text: string) => void;
}

const PLATFORMS: PlatformGuide[] = ["shopify", "wordpress", "custom"];

export function SnippetBlock({
  code,
  copyLabel = "FTDP Website Snippet",
  title,
  subtitle,
  showPlatformGuides = true,
  detailedGuides = false,
  onCopy,
}: SnippetBlockProps) {
  const [platform, setPlatform] = useState<PlatformGuide>("shopify");
  const guide = PLATFORM_INSTALL_GUIDES[platform];

  return (
    <div>
      {showPlatformGuides && (
        <>
          <div className="ftd-pill-tabs" style={{ margin: "0.85em 0" }}>
            {PLATFORMS.map((p) => (
              <button
                key={p}
                type="button"
                className={`ftd-pill-tab ${platform === p ? "active" : ""}`}
                onClick={() => setPlatform(p)}
              >
                {PLATFORM_INSTALL_GUIDES[p].label}
              </button>
            ))}
          </div>

          <div className="ftd-sub-box" style={{ background: "#F3EEE3", marginBottom: "0.95em" }}>
            {detailedGuides ? (
              <ol style={{ margin: 0, paddingLeft: "1.25em", fontSize: "0.9rem" }}>
                {guide.steps.map((stepText, idx) => (
                  <li
                    key={stepText}
                    style={{ marginBottom: idx < guide.steps.length - 1 ? "0.3em" : 0 }}
                  >
                    {stepText}
                  </li>
                ))}
              </ol>
            ) : (
              <div style={{ fontSize: "0.84rem" }}>{guide.shortSummary}</div>
            )}
          </div>
        </>
      )}

      <div className="ftd-row ftd-between" style={{ marginBottom: "0.45em" }}>
        <div>
          {title && (
            <strong style={{ fontSize: "0.92rem", color: "var(--ftd-heading-light)", display: "block" }}>
              {title}
            </strong>
          )}
          {subtitle && (
            <div style={{ fontSize: "0.8rem", color: "var(--ftd-text-light-muted)" }}>{subtitle}</div>
          )}
        </div>
        <button
          type="button"
          className="ftd-btn ftd-btn-primary ftd-btn-sm"
          onClick={() => onCopy(copyLabel, code)}
        >
          Copy Snippet
        </button>
      </div>

      <pre className="ftd-code" style={{ fontSize: "0.76rem", marginBottom: 0 }}>
        {code}
      </pre>
    </div>
  );
}
