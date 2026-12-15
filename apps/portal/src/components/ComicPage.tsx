import React, { useState } from "react";

interface ComicPageProps {
  onOpenOnboard: () => void;
  onOpenUseCases: () => void;
  onOpenDevelopers: () => void;
}

const COMIC_PDF_URL = "/docs/FTDP_x_Panorama_Simple_Emoji_Comic.pdf";

interface SwitchItem {
  id: string;
  emoji: string;
  label: string;
  sampleSignal: string;
}

const CONSENT_SWITCHES: SwitchItem[] = [
  { id: "stats", emoji: "📊", label: "Stats", sampleSignal: "Visited tech section" },
  { id: "news", emoji: "📰", label: "News", sampleSignal: "Someone liked tech news" },
  { id: "ai", emoji: "🤖", label: "AI", sampleSignal: "Opted-in AI corpus trend" },
  { id: "ads", emoji: "🎯", label: "Fair Ads", sampleSignal: "Interested in running gear" },
];

export function ComicPage({
  onOpenOnboard,
  onOpenUseCases,
  onOpenDevelopers,
}: ComicPageProps) {
  const [switches, setSwitches] = useState<Record<string, boolean>>({
    stats: true,
    news: true,
    ai: false,
    ads: true,
  });

  function toggleSwitch(id: string) {
    setSwitches((prev) => ({ ...prev, [id]: !prev[id] }));
  }

  const activeSignals = CONSENT_SWITCHES.filter((s) => switches[s.id]);
  const liveAnonSample =
    activeSignals.length > 0
      ? `"${activeSignals[activeSignals.length > 1 ? 1 : 0].sampleSignal}"`
      : '"All switches OFF — 0 signals shared!"';

  return (
    <main>
      {/* Top Hero Header */}
      <section className="v2-docs-banner" style={{ padding: "30px 0 26px" }}>
        <div className="v2-container">
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "flex-end",
              justifyContent: "space-between",
              gap: 16,
            }}
          >
            <div style={{ maxWidth: 680 }}>
              <span className="v2-eyebrow gold">Interactive Visual Guide · Zero Jargon</span>
              <h1
                className="v2-hero-title"
                style={{ fontSize: "clamp(1.75rem, 3.2vw, 2.45rem)", marginBottom: 8 }}
              >
                How Fair Trade Data &amp; Panorama Work Together
              </h1>
              <p
                style={{
                  color: "rgba(235, 245, 250, 0.84)",
                  marginBottom: 0,
                  fontSize: "0.96rem",
                  lineHeight: 1.55,
                }}
              >
                Click the switches in Step 1 to see how consent controls flow live into your
                Anonymous Box while keeping your private identity permanently locked away.
              </p>
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              <a
                className="v2-btn v2-btn-glass v2-btn-sm"
                href={COMIC_PDF_URL}
                download="FTDP_x_Panorama_Simple_Emoji_Comic.pdf"
              >
                Download PDF Version ↓
              </a>
            </div>
          </div>
        </div>
      </section>

      {/* Coded Interactive 4-Step Comic Sheet */}
      <section className="v2-band v2-band-cream" style={{ paddingTop: 34 }}>
        <div className="v2-container">
          <div className="v2-comic-sheet">
            {/* Dark Comic Header Bar */}
            <div className="v2-comic-banner">
              <div className="v2-comic-banner-title">
                <span aria-hidden="true">🔒</span>
                <span>HOW THEY WORK TOGETHER PRIVATELY (IN 4 EASY STEPS!)</span>
              </div>
              <span className="v2-comic-banner-pill">ZERO TRACKING · ZERO PEEPING</span>
            </div>

            {/* 2x2 Responsive Comic Panel Grid */}
            <div className="v2-comic-grid">
              {/* STEP 1 */}
              <article className="v2-comic-panel panel-blue">
                <div className="v2-comic-panel-head">
                  <span>STEP 1 · YOU PICK YOUR SWITCHES</span>
                  <span aria-hidden="true">🎛️</span>
                </div>
                <div className="v2-comic-panel-body">
                  <div className="v2-comic-emoji-row" aria-hidden="true">
                    <span className="v2-comic-emoji-lg">🙋‍♀️</span>
                    <span className="v2-comic-arrow">→</span>
                    <span className="v2-comic-emoji-lg">✅</span>
                    <span className="v2-comic-emoji-lg">❌</span>
                  </div>

                  <div className="v2-comic-switches" role="group" aria-label="Interactive consent switches">
                    {CONSENT_SWITCHES.map((sw) => {
                      const isOn = switches[sw.id];
                      return (
                        <button
                          key={sw.id}
                          type="button"
                          aria-pressed={isOn}
                          className={`v2-comic-switch ${isOn ? "is-on" : "is-off"}`}
                          onClick={() => toggleSwitch(sw.id)}
                        >
                          <span aria-hidden="true">{sw.emoji}</span>
                          <span>
                            {sw.label}: <strong>{isOn ? "ON" : "OFF"}</strong>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="v2-comic-panel-foot">
                  You stay in control! If a switch is OFF, the rules mathematically block anyone
                  from using it.
                </div>
              </article>

              {/* STEP 2 */}
              <article className="v2-comic-panel panel-mint">
                <div className="v2-comic-panel-head">
                  <span>STEP 2 · FTDP SPLITS DATA INTO TWO BOXES</span>
                  <span aria-hidden="true">📦</span>
                </div>
                <div className="v2-comic-panel-body">
                  <div className="v2-comic-boxes">
                    <div className="v2-comic-subbox box-anon">
                      <div className="v2-comic-emoji-md" aria-hidden="true">🌿 📊</div>
                      <div className="v2-comic-subbox-title text-green">ANONYMOUS BOX</div>
                      <div className="v2-comic-subbox-desc">{liveAnonSample}</div>
                      <span className="v2-comic-subpill pill-green">
                        {activeSignals.length > 0 ? "→ Safe for Panorama!" : "⏸ Paused by You"}
                      </span>
                    </div>

                    <div className="v2-comic-subbox box-safe">
                      <div className="v2-comic-emoji-md" aria-hidden="true">🔒 🧱</div>
                      <div className="v2-comic-subbox-title text-red">LOCKED PRIVATE SAFE</div>
                      <div className="v2-comic-subbox-desc">Name, email, IP address</div>
                      <span className="v2-comic-subpill pill-red">⛔ NEVER Shared!</span>
                    </div>
                  </div>
                </div>
                <div className="v2-comic-panel-foot">
                  Your private identity is encrypted &amp; walled off from the network—Panorama only
                  sees anonymous signals!
                </div>
              </article>

              {/* STEP 3 */}
              <article className="v2-comic-panel panel-lavender">
                <div className="v2-comic-panel-head">
                  <span>STEP 3 · MATH PROVES VIEWS (NO PEEKING!)</span>
                  <span aria-hidden="true">🧮</span>
                </div>
                <div className="v2-comic-panel-body">
                  <div className="v2-comic-emoji-row" aria-hidden="true">
                    <span className="v2-comic-emoji-lg">👀</span>
                    <span className="v2-comic-arrow">→</span>
                    <span className="v2-comic-emoji-lg">🧮</span>
                    <span className="v2-comic-arrow">→</span>
                    <span className="v2-comic-emoji-lg">📜</span>
                    <span className="v2-comic-emoji-lg">⏰</span>
                    <span className="v2-comic-emoji-lg">✂️</span>
                  </div>

                  <div className="v2-comic-bubble">
                    <div className="v2-comic-bubble-main">
                      &ldquo;Was the ad really seen? <strong>YES! ✅</strong> &nbsp;Who watched it?{" "}
                      <strong>SECRET! 🙈</strong>&rdquo;
                    </div>
                    <div className="v2-comic-bubble-sub">
                      Plus: When a buyer&apos;s timer expires, FTDP auto-snips access! ✂️
                    </div>
                  </div>
                </div>
                <div className="v2-comic-panel-foot">
                  Panorama checks real screen visibility &amp; creates a Zero-Knowledge math
                  receipt—zero personal data stored!
                </div>
              </article>

              {/* STEP 4 */}
              <article className="v2-comic-panel panel-green">
                <div className="v2-comic-panel-head">
                  <span>STEP 4 · INSTANT FAIR PAYOUTS FOR ALL!</span>
                  <span aria-hidden="true">💰</span>
                </div>
                <div className="v2-comic-panel-body">
                  <div className="v2-comic-payout-banner">
                    <span aria-hidden="true">🏢 💵</span>
                    <span>
                      Advertiser Pays → Only <strong>3.5% Fee</strong> →{" "}
                      <strong>96.5% Auto-Splits!</strong>
                    </span>
                  </div>

                  <div className="v2-comic-payout-cards">
                    <div className="v2-comic-mini-card">
                      <div className="v2-comic-emoji-sm" aria-hidden="true">🙋‍♀️</div>
                      <strong>You (Viewer)</strong>
                      <span className="text-green">Gets Paid!</span>
                    </div>
                    <div className="v2-comic-mini-card">
                      <div className="v2-comic-emoji-sm" aria-hidden="true">📰</div>
                      <strong>Publisher</strong>
                      <span className="text-green">Gets Paid!</span>
                    </div>
                    <div className="v2-comic-mini-card">
                      <div className="v2-comic-emoji-sm" aria-hidden="true">🎬</div>
                      <strong>Creator</strong>
                      <span className="text-green">Gets Paid!</span>
                    </div>
                  </div>
                </div>
                <div className="v2-comic-panel-foot">
                  Everyone claims their USDC share straight to their wallet in seconds—no 60-day
                  waiting &amp; no greedy middlemen!
                </div>
              </article>
            </div>

            {/* Bottom Simple Rule Footer */}
            <div className="v2-comic-rulebar">
              <span>
                <strong>Simple rule:</strong> Your Identity Stays Locked 🔒 · Only Math Proofs &amp;
                Anonymous Trends Move ✨ · Rewards Split Automatically 💰
              </span>
            </div>
          </div>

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
                earning transparent USDC payouts (96.5% to publishers) on Solana Mainnet-Beta.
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
    </main>
  );
}
