import React, { useEffect, useState } from "react";

interface ComicPageProps {
  onOpenOnboard: () => void;
  onOpenUseCases: () => void;
  onOpenDevelopers: () => void;
}

const COMIC_PDF_URL = "/docs/FTDP_x_Panorama_Simple_Emoji_Comic.pdf";

const COMIC_PAGES = [
  {
    page: 1,
    src: "/images/comic/comic-page-1.png",
    shortLabel: "Page 1 · Meet FTDP & Panorama",
    title: "The Old Web2 Way vs. Fair Trade Data + Panorama",
    summary:
      "Why legacy ad brokers take 30%–50% while tracking your personal info — and how FTDP locks your identity in a vault while Panorama proves real ad views without knowing who you are.",
  },
  {
    page: 2,
    src: "/images/comic/comic-page-2.png",
    shortLabel: "Page 2 · 4 Private Steps",
    title: "How They Work Together Privately (In 4 Easy Steps)",
    summary:
      "1. You pick your consent switches → 2. FTDP splits signals into an Anonymous Box and a Locked Private Safe → 3. Zero-Knowledge math proves views with auto-expiring timers → 4. Instant USDC payouts.",
  },
  {
    page: 3,
    src: "/images/comic/comic-page-3.png",
    shortLabel: "Page 3 · Ecosystem Stack",
    title: "How Our Repos Fit Together Today & What's Next",
    summary:
      "One shared open-source privacy shield and USDC payout engine powering Streamy, TopNews, RateMyVideo, Panorama Protocol, and Comment Protocol.",
  },
];

export function ComicPage({
  onOpenOnboard,
  onOpenUseCases,
  onOpenDevelopers,
}: ComicPageProps) {
  const [viewMode, setViewMode] = useState<"scroll" | "slides">("scroll");
  const [activeSlide, setActiveSlide] = useState<number>(0);
  const [zoomSrc, setZoomSrc] = useState<string | null>(null);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && zoomSrc) {
        setZoomSrc(null);
        return;
      }
      if (viewMode === "slides" && !zoomSrc) {
        if (e.key === "ArrowRight") {
          setActiveSlide((i) => Math.min(COMIC_PAGES.length - 1, i + 1));
        } else if (e.key === "ArrowLeft") {
          setActiveSlide((i) => Math.max(0, i - 1));
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [viewMode, zoomSrc]);

  const current = COMIC_PAGES[activeSlide];

  return (
    <main>
      {/* Top Banner */}
      <section className="v2-docs-banner">
        <div className="v2-container">
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", justifyContent: "space-between", gap: 18 }}>
            <div style={{ maxWidth: 700 }}>
              <span className="v2-eyebrow gold">3-Page Visual Explainer · Zero Jargon</span>
              <h1 className="v2-hero-title" style={{ fontSize: "clamp(1.8rem, 3.4vw, 2.6rem)", marginBottom: 10 }}>
                Fair Trade Data × Panorama: The Emoji Comic Guide
              </h1>
              <p style={{ color: "rgba(235, 245, 250, 0.84)", marginBottom: 0, fontSize: "0.98rem", lineHeight: 1.6 }}>
                Understand how Fair Trade Data Protocol and Panorama Protocol protect personal
                identity, prove real human ad views with math, and split USDC rewards fairly — in
                three quick visual pages.
              </p>
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
              <a
                className="v2-btn v2-btn-gold v2-btn-sm"
                href={COMIC_PDF_URL}
                download="FTDP_x_Panorama_Simple_Emoji_Comic.pdf"
              >
                Download 3-Page PDF ↓
              </a>
              <a
                className="v2-btn v2-btn-glass v2-btn-sm"
                href={COMIC_PDF_URL}
                target="_blank"
                rel="noreferrer"
              >
                Open Full PDF ↗
              </a>
            </div>
          </div>
        </div>
      </section>

      {/* Comic Viewer Section */}
      <section className="v2-band v2-band-cream" style={{ paddingTop: 38 }}>
        <div className="v2-container">
          {/* Controls Strip */}
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              marginBottom: 24,
            }}
          >
            <div className="v2-tab-strip" style={{ marginBottom: 0 }}>
              <button
                type="button"
                className={`v2-tab-pill ${viewMode === "scroll" ? "active" : ""}`}
                onClick={() => setViewMode("scroll")}
              >
                All 3 Pages (Scroll)
              </button>
              <button
                type="button"
                className={`v2-tab-pill ${viewMode === "slides" ? "active" : ""}`}
                onClick={() => setViewMode("slides")}
              >
                Slide-by-Slide Viewer
              </button>
            </div>

            <span style={{ fontSize: "0.82rem", color: "var(--v2-slate)", opacity: 0.78 }}>
              Tip: Tap or click any comic page to zoom fullscreen.
            </span>
          </div>

          {viewMode === "scroll" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 28 }}>
              {COMIC_PAGES.map((item) => (
                <article key={item.page} className="v2-comic-frame">
                  <div className="v2-comic-frame-header">
                    <div>
                      <span className="v2-pill gold" style={{ marginRight: 8 }}>
                        Page {item.page} of 3
                      </span>
                      <strong style={{ color: "var(--v2-navy)", fontFamily: "var(--ftd-font-display)", fontSize: "1.02rem" }}>
                        {item.title}
                      </strong>
                    </div>
                    <button
                      type="button"
                      className="v2-btn v2-btn-outline v2-btn-sm"
                      onClick={() => setZoomSrc(item.src)}
                    >
                      Zoom Fullscreen ⤢
                    </button>
                  </div>

                  <button
                    type="button"
                    className="v2-comic-img-btn"
                    onClick={() => setZoomSrc(item.src)}
                    aria-label={`Zoom Page ${item.page}: ${item.title}`}
                  >
                    <img
                      src={item.src}
                      alt={`FTDP x Panorama Emoji Comic Page ${item.page}: ${item.title}`}
                      className="v2-comic-img"
                      loading={item.page === 1 ? "eager" : "lazy"}
                    />
                  </button>

                  <p className="v2-comic-caption">{item.summary}</p>
                </article>
              ))}
            </div>
          ) : (
            <div>
              {/* Slide Selector Pills */}
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 16 }}>
                {COMIC_PAGES.map((item, idx) => (
                  <button
                    key={item.page}
                    type="button"
                    className={`v2-btn v2-btn-sm ${activeSlide === idx ? "v2-btn-primary" : "v2-btn-outline"}`}
                    onClick={() => setActiveSlide(idx)}
                  >
                    {item.shortLabel}
                  </button>
                ))}
              </div>

              <article className="v2-comic-frame">
                <div className="v2-comic-frame-header">
                  <div>
                    <span className="v2-pill gold" style={{ marginRight: 8 }}>
                      Page {current.page} of 3
                    </span>
                    <strong style={{ color: "var(--v2-navy)", fontFamily: "var(--ftd-font-display)", fontSize: "1.02rem" }}>
                      {current.title}
                    </strong>
                  </div>
                  <button
                    type="button"
                    className="v2-btn v2-btn-outline v2-btn-sm"
                    onClick={() => setZoomSrc(current.src)}
                  >
                    Zoom Fullscreen ⤢
                  </button>
                </div>

                <button
                  type="button"
                  className="v2-comic-img-btn"
                  onClick={() => setZoomSrc(current.src)}
                  aria-label={`Zoom Page ${current.page}: ${current.title}`}
                >
                  <img
                    src={current.src}
                    alt={`FTDP x Panorama Emoji Comic Page ${current.page}: ${current.title}`}
                    className="v2-comic-img"
                  />
                </button>

                <p className="v2-comic-caption">{current.summary}</p>

                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    padding: "14px 18px",
                    borderTop: "1px solid var(--v2-border)",
                    background: "var(--v2-sand)",
                  }}
                >
                  <button
                    type="button"
                    className="v2-btn v2-btn-outline v2-btn-sm"
                    disabled={activeSlide === 0}
                    onClick={() => setActiveSlide((i) => Math.max(0, i - 1))}
                  >
                    ← Previous Page
                  </button>
                  <span style={{ fontFamily: "var(--v2-mono)", fontSize: "0.78rem", color: "var(--v2-navy)", fontWeight: 600 }}>
                    {current.page} / {COMIC_PAGES.length}
                  </span>
                  <button
                    type="button"
                    className="v2-btn v2-btn-primary v2-btn-sm"
                    disabled={activeSlide === COMIC_PAGES.length - 1}
                    onClick={() => setActiveSlide((i) => Math.min(COMIC_PAGES.length - 1, i + 1))}
                  >
                    Next Page →
                  </button>
                </div>
              </article>
            </div>
          )}

          {/* Bottom CTA */}
          <div className="v2-band-dark v2-cta-banner">
            <div style={{ maxWidth: 600 }}>
              <span className="v2-eyebrow dark" style={{ marginBottom: 10 }}>
                Ready to Try It on Your Site?
              </span>
              <h2 className="v2-section-h2" style={{ color: "#ffffff", marginBottom: 8 }}>
                Connect Your Website in Under 5 Minutes
              </h2>
              <p style={{ color: "rgba(235, 245, 250, 0.82)", marginBottom: 0 }}>
                Verify one DNS TXT record, drop in one privacy-firewall script tag, and start
                earning transparent USDC payouts from privacy-first behavioral data unions.
              </p>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
              <button type="button" className="v2-btn v2-btn-gold" onClick={onOpenOnboard}>
                Connect Website →
              </button>
              <button type="button" className="v2-btn v2-btn-glass" onClick={onOpenUseCases}>
                Explore Use Cases
              </button>
              <button type="button" className="v2-btn v2-btn-glass" onClick={onOpenDevelopers}>
                Read Docs
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Fullscreen Lightbox */}
      {zoomSrc && (
        <div
          className="v2-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label="Comic page fullscreen preview"
          onClick={() => setZoomSrc(null)}
        >
          <button
            type="button"
            className="v2-lightbox-close"
            onClick={() => setZoomSrc(null)}
            aria-label="Close fullscreen view"
          >
            ✕ Close
          </button>
          <img
            src={zoomSrc}
            alt="Fullscreen comic page"
            className="v2-lightbox-img"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </main>
  );
}
