import React from "react";

export const SITE_OWNER_GUIDE_PDF_URL = "/downloads/fair-trade-data-site-owner-guide.pdf";
export const SITE_OWNER_GUIDE_PDF_FILENAME = "Fair-Trade-Data-Site-Owner-Guide.pdf";

export function SiteOwnerGuideBar() {
  return (
    <section
      className="v2-guide-cta-wrap"
      aria-label="Download the Free Site Owner Guide PDF"
    >
      <div className="v2-container">
        <div className="v2-guide-cta-bar">
          <div className="v2-guide-cta-left">
            <div className="v2-guide-pdf-icon" aria-hidden="true">
              <svg width="26" height="32" viewBox="0 0 26 32" fill="none">
                <rect
                  x="1"
                  y="1"
                  width="24"
                  height="30"
                  rx="4"
                  fill="#fffcf5"
                  stroke="#e49c30"
                  strokeWidth="1.5"
                />
                <path d="M16 1v6a2 2 0 0 0 2 2h7" stroke="#e49c30" strokeWidth="1.4" />
                <rect x="4.5" y="12.5" width="17" height="3" rx="1.5" fill="#124e73" opacity="0.9" />
                <rect x="4.5" y="17.5" width="12" height="2" rx="1" fill="#68c7bd" />
                <rect x="4.5" y="21.5" width="14" height="2" rx="1" fill="#9fb3c2" />
                <rect x="4.5" y="25.5" width="9" height="2" rx="1" fill="#e49c30" />
              </svg>
              <span>PDF</span>
            </div>
            <div className="v2-guide-cta-copy">
              <div className="v2-guide-cta-eyebrow">
                <span className="v2-guide-cta-dot" aria-hidden="true" />
                Free 8-Page Plain-English Guide
              </div>
              <h2 className="v2-guide-cta-title">
                How to Set Up &amp; Maximize Your Site on FTDP
              </h2>
              <p className="v2-guide-cta-desc">
                Zero jargon — step-by-step setup, free Compliance Suite, privacy-safe pixels,
                pricing, and how your site earns <strong>96.5%</strong> in digital US dollars.
              </p>
            </div>
          </div>

          <div className="v2-guide-cta-actions">
            <a
              className="v2-btn v2-btn-gold v2-btn-lg v2-guide-cta-btn"
              href={SITE_OWNER_GUIDE_PDF_URL}
              download={SITE_OWNER_GUIDE_PDF_FILENAME}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M8 2v7.5m0 0L4.8 6.3M8 9.5l3.2-3.2M2.5 11.5v1a1.5 1.5 0 0 0 1.5 1.5h8a1.5 1.5 0 0 0 1.5-1.5v-1"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              Download Free PDF
            </a>
            <a
              className="v2-guide-cta-preview"
              href={SITE_OWNER_GUIDE_PDF_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              Read in browser ↗
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}
