import React, { useEffect, useRef } from "react";
import { LearnTopic } from "./LearnPages";
import { ViewMode } from "../lib/types";
import { truncateAddress } from "../lib/format";

interface NavbarProps {
  view: ViewMode;
  learnTopic: LearnTopic;
  learnMenuOpen: boolean;
  setLearnMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
  mobileMenuOpen: boolean;
  setMobileMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
  authenticated: boolean;
  privyEnabled: boolean;
  userEmail: string;
  solanaWallet: string;
  evmWallet: string;
  hasBearerJwt: boolean;
  onGoHome: () => void;
  onOpenLearn: (topic: LearnTopic) => void;
  onOpenOnboard: () => void;
  onOpenDashboard: () => void;
  onOpenDevelopers: () => void;
  onSignIn: () => void;
  onSignOut: () => void;
}

const LEARN_DROPDOWN_ITEMS: Array<{ topic: LearnTopic; title: string; subtitle: string; mobileLabel: string }> = [
  {
    topic: "how-it-works",
    title: "How It Works (Plain English)",
    subtitle: "Everyday analogy, 4-stage flow & what changes",
    mobileLabel: "How It Works",
  },
  {
    topic: "user-journey",
    title: "B2B User Journey",
    subtitle: "Website signup & snippet → Panorama Protocol privacy-safe ads",
    mobileLabel: "B2B User Journey",
  },
  {
    topic: "data-unions",
    title: "Data Unions & O(1) Payouts",
    subtitle: "Solana Mainnet-Beta programs + interactive split simulator",
    mobileLabel: "Data Unions & O(1) Payouts",
  },
  {
    topic: "privacy-defradb",
    title: "Privacy & Source defradb.rs",
    subtitle: "What's pooled vs. hard-blocked & encrypted",
    mobileLabel: "Privacy & Source defradb.rs",
  },
  {
    topic: "ecosystem",
    title: "Ecosystem & Comment Protocol",
    subtitle: "Panorama Protocol Ads, Streamy & Top News",
    mobileLabel: "Ecosystem & Comment Protocol",
  },
];

export function Navbar({
  view,
  learnTopic,
  learnMenuOpen,
  setLearnMenuOpen,
  mobileMenuOpen,
  setMobileMenuOpen,
  authenticated,
  privyEnabled,
  userEmail,
  solanaWallet,
  evmWallet,
  hasBearerJwt,
  onGoHome,
  onOpenLearn,
  onOpenOnboard,
  onOpenDashboard,
  onOpenDevelopers,
  onSignIn,
  onSignOut,
}: NavbarProps) {
  const dropdownRef = useRef<HTMLDivElement | null>(null);
  const isSignedIn = Boolean(authenticated || solanaWallet || evmWallet);

  useEffect(() => {
    if (!learnMenuOpen && !mobileMenuOpen) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setLearnMenuOpen(false);
        setMobileMenuOpen(false);
      }
    }
    function handleMouseDown(e: MouseEvent) {
      if (learnMenuOpen && dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setLearnMenuOpen(false);
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("mousedown", handleMouseDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("mousedown", handleMouseDown);
    };
  }, [learnMenuOpen, mobileMenuOpen, setLearnMenuOpen, setMobileMenuOpen]);

  const accountLabel = userEmail
    ? `${userEmail.split("@")[0].slice(0, 12)}${hasBearerJwt ? " ✓" : ""}`
    : solanaWallet
    ? `SOL ${truncateAddress(solanaWallet, 4, 4)}${hasBearerJwt ? " ✓" : ""}`
    : `ETH ${truncateAddress(evmWallet, 5, 3)}${hasBearerJwt ? " ✓" : ""}`;

  return (
    <>
      <header className="ftd-navbar">
        <div className="ftd-navbar-inner">
          <button
            type="button"
            className="ftd-logo-btn"
            aria-label="Fair Trade Data Foundation Home"
            onClick={onGoHome}
          >
            <img src="/images/hero-logo.png" alt="Fair Trade Data Foundation" className="ftd-logo-img" />
          </button>

          <nav className="ftd-nav-actions" aria-label="Primary navigation">
            <button
              type="button"
              className={`ftd-nav-link ${view === "home" ? "active" : ""}`}
              onClick={onGoHome}
            >
              Home
            </button>

            <div className="ftd-dropdown" ref={dropdownRef}>
              <button
                type="button"
                className={`ftd-nav-link ${
                  view === "learn" && learnTopic !== "roadmap" && learnTopic !== "user-journey" ? "active" : ""
                }`}
                aria-expanded={learnMenuOpen}
                aria-haspopup="menu"
                onClick={() => setLearnMenuOpen((o) => !o)}
              >
                Learn ▾
              </button>
              {learnMenuOpen && (
                <div className="ftd-dropdown-menu" role="menu">
                  {LEARN_DROPDOWN_ITEMS.map((item) => (
                    <button
                      key={item.topic}
                      type="button"
                      role="menuitem"
                      className="ftd-dropdown-item"
                      onClick={() => onOpenLearn(item.topic)}
                    >
                      <strong>{item.title}</strong>
                      <span>{item.subtitle}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <button
              type="button"
              className={`ftd-nav-link ${view === "onboard" ? "active" : ""}`}
              onClick={onOpenOnboard}
            >
              Get Started
            </button>

            <button
              type="button"
              className={`ftd-nav-link ${view === "dashboard" ? "active" : ""}`}
              onClick={onOpenDashboard}
            >
              Dashboard
            </button>

            <button
              type="button"
              className={`ftd-nav-link ${view === "developers" ? "active" : ""}`}
              onClick={onOpenDevelopers}
            >
              Developers
            </button>

            <button
              type="button"
              className={`ftd-nav-link ${view === "learn" && learnTopic === "roadmap" ? "active" : ""}`}
              onClick={() => onOpenLearn("roadmap")}
            >
              Roadmap
            </button>

            {isSignedIn ? (
              <div style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                <button
                  type="button"
                  className="ftd-btn ftd-btn-primary ftd-btn-sm"
                  onClick={onOpenDashboard}
                  title="Open your Live Data Union Dashboard"
                >
                  {accountLabel}
                </button>
                <button
                  type="button"
                  className="ftd-nav-link"
                  style={{ fontSize: "0.78rem", padding: "0.2em 0.45em" }}
                  onClick={onSignOut}
                >
                  Sign Out
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="ftd-btn ftd-btn-primary ftd-btn-sm"
                onClick={onSignIn}
                data-testid="navbar-privy-login"
              >
                {privyEnabled ? "Log In" : "Connect Wallet"}
              </button>
            )}
          </nav>

          {/* Always-Visible Mobile Log In + Hamburger Button (shown <= 820px) */}
          <div className="ftd-mobile-header-actions">
            {isSignedIn ? (
              <button type="button" className="ftd-btn ftd-btn-primary ftd-btn-sm" onClick={onOpenDashboard}>
                Dashboard
              </button>
            ) : (
              <button
                type="button"
                className="ftd-btn ftd-btn-primary ftd-btn-sm"
                onClick={onSignIn}
                data-testid="mobile-privy-login"
              >
                {privyEnabled ? "Log In" : "Connect"}
              </button>
            )}

            <button
              type="button"
              className="ftd-hamburger-btn"
              aria-label={mobileMenuOpen ? "Close menu" : "Open menu"}
              aria-expanded={mobileMenuOpen}
              onClick={() => setMobileMenuOpen((o) => !o)}
            >
              {mobileMenuOpen ? (
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              ) : (
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                  <line x1="3" y1="6" x2="21" y2="6" />
                  <line x1="3" y1="12" x2="21" y2="12" />
                  <line x1="3" y1="18" x2="21" y2="18" />
                </svg>
              )}
            </button>
          </div>
        </div>
      </header>

      <nav className={`ftd-mobile-drawer ${mobileMenuOpen ? "is-open" : ""}`} aria-label="Mobile navigation">
        <div className="ftd-mobile-drawer-list">
          <button
            type="button"
            className={`ftd-mobile-link ${view === "home" ? "active" : ""}`}
            onClick={onGoHome}
          >
            Home
          </button>

          <div className="ftd-mobile-section-label">Learn (Plain English)</div>
          {LEARN_DROPDOWN_ITEMS.map((item) => (
            <button
              key={item.topic}
              type="button"
              className={`ftd-mobile-link sub ${view === "learn" && learnTopic === item.topic ? "active" : ""}`}
              onClick={() => onOpenLearn(item.topic)}
            >
              {item.mobileLabel}
            </button>
          ))}

          <div className="ftd-mobile-section-label">Build &amp; Track</div>
          <button
            type="button"
            className={`ftd-mobile-link ${view === "dashboard" ? "active" : ""}`}
            onClick={onOpenDashboard}
          >
            Live Data Dashboard
          </button>
          <button
            type="button"
            className={`ftd-mobile-link ${view === "developers" ? "active" : ""}`}
            onClick={onOpenDevelopers}
          >
            Developers &amp; API Docs
          </button>
          <button
            type="button"
            className={`ftd-mobile-link ${view === "learn" && learnTopic === "roadmap" ? "active" : ""}`}
            onClick={() => onOpenLearn("roadmap")}
          >
            Roadmap &amp; Upgrades
          </button>

          <div style={{ marginTop: "10px", display: "flex", gap: "8px", flexWrap: "wrap" }}>
            <button
              type="button"
              className="ftd-btn ftd-btn-primary ftd-btn-sm"
              style={{ flex: 1 }}
              onClick={onOpenOnboard}
            >
              Onboard Website
            </button>
            {isSignedIn ? (
              <button
                type="button"
                className="ftd-btn ftd-btn-outline ftd-btn-sm"
                style={{ flex: 1 }}
                onClick={() => {
                  setMobileMenuOpen(false);
                  onSignOut();
                }}
              >
                Sign Out ({userEmail ? userEmail.split("@")[0].slice(0, 10) : "Connected"})
              </button>
            ) : (
              <button
                type="button"
                className="ftd-btn ftd-btn-outline ftd-btn-sm"
                style={{ flex: 1 }}
                onClick={() => {
                  setMobileMenuOpen(false);
                  onSignIn();
                }}
              >
                {privyEnabled ? "Sign In (Email / Wallet)" : "Connect Wallet"}
              </button>
            )}
          </div>
        </div>
      </nav>
    </>
  );
}
