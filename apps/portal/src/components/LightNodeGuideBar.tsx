import React from "react";

export const LIGHT_NODE_GUIDE_PDF_URL = "/downloads/fair-trade-data-light-nodes-guide.pdf";
export const LIGHT_NODE_GUIDE_PDF_FILENAME = "Fair-Trade-Data-Light-Nodes-Guide.pdf";
export const LIGHT_NODE_GUIDE_BANNER_IMG = "/images/light-node-guide-banner.jpg";

interface LightNodeGuideBarProps {
  /** Use "band" between full-width page sections, or "inline" inside centered containers. */
  variant?: "band" | "inline";
}

export function LightNodeGuideBar({ variant = "inline" }: LightNodeGuideBarProps) {
  const card = (
    <div className={`v2-guide-showcase ${variant === "inline" ? "is-inline" : ""}`}>
      <div className="v2-guide-showcase-art" aria-hidden="true">
        <img
          src={LIGHT_NODE_GUIDE_BANNER_IMG}
          alt=""
          aria-hidden="true"
          decoding="async"
          loading="lazy"
        />
      </div>
      <div className="v2-guide-showcase-scrim" aria-hidden="true" />

      <div className="v2-guide-showcase-content">
        <div className="v2-guide-showcase-eyebrow">
          <span className="v2-guide-showcase-dot" aria-hidden="true" />
          Free 6-Page Visual Explainer · Illustrated Guide
        </div>

        <h2 className="v2-guide-showcase-title">
          How Light Nodes &amp;{" "}
          <span className="v2-guide-showcase-accent">Data Unions Work.</span>
        </h2>

        <p className="v2-guide-showcase-desc">
          A clear, illustrated walkthrough of client-side privacy firewalls, cooperative zero-PII
          Data Unions, constant-time <strong>96.5%</strong> USDC splitting, 196-byte Groth16 proofs,
          and 1-of-N browser verification.
        </p>

        <div className="v2-guide-showcase-perks" aria-label="Guide highlights">
          <span>✓ Zero-PII Architecture</span>
          <span>✓ 196-Byte Groth16 Proofs</span>
          <span>✓ Printable 6-Page PDF</span>
        </div>

        <div className="v2-guide-showcase-actions">
          <a
            className="v2-btn v2-btn-gold v2-btn-lg v2-guide-showcase-primary"
            href={LIGHT_NODE_GUIDE_PDF_URL}
            download={LIGHT_NODE_GUIDE_PDF_FILENAME}
          >
            <svg width="17" height="17" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M8 2v7.5m0 0L4.8 6.3M8 9.5l3.2-3.2M2.5 11.5v1a1.5 1.5 0 0 0 1.5 1.5h8a1.5 1.5 0 0 0 1.5-1.5v-1"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            Download Illustrated Guide (PDF)
          </a>
          <a
            className="v2-guide-showcase-secondary"
            href={LIGHT_NODE_GUIDE_PDF_URL}
            target="_blank"
            rel="noopener noreferrer"
          >
            Read in Browser ↗
          </a>
        </div>
      </div>

      <div className="v2-guide-showcase-badge" aria-hidden="true">
        <strong>6</strong>
        <span>PAGES</span>
      </div>
    </div>
  );

  if (variant === "inline") {
    return (
      <div
        className="v2-guide-inline-wrap"
        role="region"
        aria-label="Download the Free Light Nodes and Data Unions Illustrated Guide PDF"
      >
        {card}
      </div>
    );
  }

  return (
    <section
      className="v2-guide-band-wrap"
      aria-label="Download the Free Light Nodes and Data Unions Illustrated Guide PDF"
    >
      <div className="v2-container">{card}</div>
    </section>
  );
}
