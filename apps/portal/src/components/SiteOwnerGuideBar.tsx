import React from "react";

export const SITE_OWNER_GUIDE_PDF_URL = "/downloads/fair-trade-data-site-owner-guide.pdf";
export const SITE_OWNER_GUIDE_PDF_FILENAME = "Fair-Trade-Data-Site-Owner-Guide.pdf";
export const SITE_OWNER_GUIDE_BANNER_IMG = "/images/site-owner-guide-banner.jpg";

interface SiteOwnerGuideBarProps {
  /** Use "band" between full-width page sections, or "inline" inside centered containers. */
  variant?: "band" | "inline";
}

export function SiteOwnerGuideBar({ variant = "band" }: SiteOwnerGuideBarProps) {
  const card = (
    <div className={`v2-guide-showcase ${variant === "inline" ? "is-inline" : ""}`}>
      <div className="v2-guide-showcase-art" aria-hidden="true">
        <img
          src={SITE_OWNER_GUIDE_BANNER_IMG}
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
          Free 8-Page Visual Playbook · 2026 Edition
        </div>

        <h2 className="v2-guide-showcase-title">
          Get Paid Fairly. Stay Compliant.{" "}
          <span className="v2-guide-showcase-accent">Zero Headaches.</span>
        </h2>

        <p className="v2-guide-showcase-desc">
          Our illustrated, plain-English guide shows any site owner how to go live in 5 minutes,
          automate GDPR/CCPA/SMS protection, keep ad pixels privacy-safe, and earn{" "}
          <strong>96.5%</strong> in digital US dollars.
        </p>

        <div className="v2-guide-showcase-perks" aria-label="Guide highlights">
          <span>✓ 5-Minute Setup</span>
          <span>✓ Free Forever Tier</span>
          <span>✓ Zero Crypto Jargon</span>
        </div>

        <div className="v2-guide-showcase-actions">
          <a
            className="v2-btn v2-btn-gold v2-btn-lg v2-guide-showcase-primary"
            href={SITE_OWNER_GUIDE_PDF_URL}
            download={SITE_OWNER_GUIDE_PDF_FILENAME}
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
            Download Free Compliance Playbook
          </a>
          <a
            className="v2-guide-showcase-secondary"
            href={SITE_OWNER_GUIDE_PDF_URL}
            target="_blank"
            rel="noopener noreferrer"
          >
            Read in Browser ↗
          </a>
        </div>
      </div>

      <div className="v2-guide-showcase-badge" aria-hidden="true">
        <strong>8</strong>
        <span>PAGES</span>
      </div>
    </div>
  );

  if (variant === "inline") {
    return (
      <div className="v2-guide-inline-wrap" role="region" aria-label="Download the Free Site Owner Playbook PDF">
        {card}
      </div>
    );
  }

  return (
    <section
      className="v2-guide-band-wrap"
      aria-label="Download the Free Site Owner Playbook PDF"
    >
      <div className="v2-container">{card}</div>
    </section>
  );
}
