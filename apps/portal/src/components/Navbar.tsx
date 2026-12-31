import React, { useEffect, useRef, useState } from "react";
import { LearnTopic } from "./LearnPages";
import { ViewMode } from "../lib/types";
import { truncateAddress } from "../lib/format";

type OpenMenu = "products" | "how-it-works" | null;

interface NavbarProps {
  view: ViewMode;
  learnTopic: LearnTopic;
  mobileMenuOpen: boolean;
  setMobileMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
  authenticated: boolean;
  privyEnabled: boolean;
  userEmail: string;
  solanaWallet: string;
  evmWallet: string;
  hasBearerJwt: boolean;
  nodeOnline?: boolean;
  onGoHome: () => void;
  onOpenDataUnions: () => void;
  onOpenUseCases: () => void;
  onOpenLivingHistory: () => void;
  onOpenPrivateUnions: () => void;
  onOpenCleanRooms: () => void;
  onOpenComplianceProofs: () => void;
  onOpenAntiReconstruction: () => void;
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
    title: "How It Works",
    subtitle: "A simple 4-step tour of Fair Trade Data",
    mobileLabel: "How It Works",
  },
  {
    topic: "light-nodes",
    title: "Light Node Program",
    subtitle: "How everyday browsers verify zero-PII proofs in real time",
    mobileLabel: "Light Node Program",
  },
  {
    topic: "data-unions",
    title: "Data Unions & Payouts",
    subtitle: "How websites pool safe trends & split US Dollars",
    mobileLabel: "Data Unions & Payouts",
  },
  {
    topic: "privacy-defradb",
    title: "Privacy & Vault Storage",
    subtitle: "How personal info stays locked on-device & encrypted",
    mobileLabel: "Privacy & Vault Storage",
  },
  {
    topic: "ecosystem",
    title: "Ecosystem & Partners",
    subtitle: "Panorama Ads, Comment Protocol & Top News",
    mobileLabel: "Ecosystem & Partners",
  },
  {
    topic: "roadmap",
    title: "Protocol Roadmap",
    subtitle: "What is live today and what is coming next",
    mobileLabel: "Protocol Roadmap",
  },
];

export function Navbar({
  view,
  learnTopic,
  mobileMenuOpen,
  setMobileMenuOpen,
  authenticated,
  privyEnabled,
  userEmail,
  solanaWallet,
  evmWallet,
  hasBearerJwt,
  onGoHome,
  onOpenDataUnions,
  onOpenUseCases,
  onOpenLivingHistory,
  onOpenPrivateUnions,
  onOpenCleanRooms,
  onOpenComplianceProofs,
  onOpenAntiReconstruction,
  onOpenLearn,
  onOpenOnboard,
  onOpenDashboard,
  onOpenDevelopers,
  onSignIn,
  onSignOut,
}: NavbarProps) {
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);

  const productsRef = useRef<HTMLDivElement | null>(null);
  const howItWorksRef = useRef<HTMLDivElement | null>(null);

  const productsTriggerRef = useRef<HTMLButtonElement | null>(null);
  const howItWorksTriggerRef = useRef<HTMLButtonElement | null>(null);
  const mobileTriggerRef = useRef<HTMLButtonElement | null>(null);

  const isSignedIn = Boolean(authenticated || solanaWallet || evmWallet);

  const closeAllMenus = () => {
    setOpenMenu(null);
    setMobileMenuOpen(false);
  };

  const learnTopicHash = (topic: LearnTopic): string =>
    topic === "roadmap" ? "/roadmap" : topic === "data-unions" ? "/data-unions-guide" : `/${topic}`;

  const handleNavAnchorClick =
    (onNavigate: () => void) => (e: React.MouseEvent<HTMLAnchorElement>) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
        closeAllMenus();
        return;
      }
      e.preventDefault();
      closeAllMenus();
      onNavigate();
    };

  const toggleMenu = (menu: Exclude<OpenMenu, null>) => {
    setOpenMenu((prev) => (prev === menu ? null : menu));
  };

  const handleMenuArrowKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    if (items.length === 0) return;
    const idx = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === "ArrowDown") {
      e.preventDefault();
      items[(idx + 1 + items.length) % items.length]?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      items[(idx - 1 + items.length) % items.length]?.focus();
    } else if (e.key === "Home") {
      e.preventDefault();
      items[0]?.focus();
    } else if (e.key === "End") {
      e.preventDefault();
      items[items.length - 1]?.focus();
    }
  };

  useEffect(() => {
    if (!openMenu && !mobileMenuOpen) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        const previousMenu = openMenu;
        const returnToMobile = mobileMenuOpen;
        setOpenMenu(null);
        setMobileMenuOpen(false);
        if (previousMenu === "products") productsTriggerRef.current?.focus();
        else if (previousMenu === "how-it-works") howItWorksTriggerRef.current?.focus();
        else if (returnToMobile) mobileTriggerRef.current?.focus();
      }
    }
    function handleMouseDown(e: MouseEvent) {
      const target = e.target as Node;
      if (openMenu === "products" && productsRef.current && !productsRef.current.contains(target)) {
        setOpenMenu(null);
      } else if (openMenu === "how-it-works" && howItWorksRef.current && !howItWorksRef.current.contains(target)) {
        setOpenMenu(null);
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("mousedown", handleMouseDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("mousedown", handleMouseDown);
    };
  }, [openMenu, mobileMenuOpen, setMobileMenuOpen]);

  const accountLabel = userEmail
    ? `${userEmail.split("@")[0].slice(0, 12)}${hasBearerJwt ? " ✓" : ""}`
    : solanaWallet
    ? `SOL ${truncateAddress(solanaWallet, 4, 4)}${hasBearerJwt ? " ✓" : ""}`
    : `ETH ${truncateAddress(evmWallet, 5, 3)}${hasBearerJwt ? " ✓" : ""}`;

  const productsActive =
    view === "data-unions" ||
    view === "private-unions" ||
    view === "clean-rooms" ||
    view === "living-history" ||
    view === "dashboard" ||
    view === "compliance";
  const howItWorksActive = view === "learn";

  return (
    <>
      <header className="v2-navbar">
        <div className="v2-navbar-inner">
          <a
            href="/"
            className="v2-brand"
            aria-label="Fair Trade Data Protocol Home"
            onClick={handleNavAnchorClick(onGoHome)}
          >
            <img src="/images/hero-logo.png" alt="Fair Trade Data Protocol" className="v2-brand-logo" />
            <span className="v2-brand-text">
              <span className="v2-brand-title">Fair Trade Data</span>
            </span>
          </a>

          <nav className="v2-nav-links" aria-label="Primary navigation">
            <div className="ftd-dropdown" ref={productsRef}>
              <button
                ref={productsTriggerRef}
                type="button"
                className={`v2-nav-item ${productsActive ? "active" : ""}`}
                aria-expanded={openMenu === "products"}
                aria-haspopup="menu"
                onClick={() => toggleMenu("products")}
              >
                Products ▾
              </button>
              {openMenu === "products" && (
                <div className="ftd-dropdown-menu" role="menu" onKeyDown={handleMenuArrowKey}>
                  <a
                    href="/compliance"
                    role="menuitem"
                    aria-current={view === "compliance" ? "page" : undefined}
                    className="ftd-dropdown-item"
                    onClick={handleNavAnchorClick(onOpenComplianceProofs)}
                  >
                    <strong>Compliance Suite</strong>
                    <span>GDPR/CCPA/TCPA consent proofs, plugins, Blind Relay &amp; USDC plans</span>
                  </a>
                  <a
                    href="/data-unions"
                    role="menuitem"
                    aria-current={view === "data-unions" ? "page" : undefined}
                    className="ftd-dropdown-item"
                    onClick={handleNavAnchorClick(onOpenDataUnions)}
                  >
                    <strong>Live Data Unions</strong>
                    <span>Browse live data pools, free previews, USDC passes &amp; bounties</span>
                  </a>
                  <a
                    href="/private-unions"
                    role="menuitem"
                    aria-current={view === "private-unions" ? "page" : undefined}
                    className="ftd-dropdown-item"
                    onClick={handleNavAnchorClick(onOpenPrivateUnions)}
                  >
                    <strong>Private Data Unions</strong>
                    <span>Invite-only data co-ops for vetted partners &amp; alliances</span>
                  </a>
                  <a
                    href="/clean-rooms"
                    role="menuitem"
                    aria-current={view === "clean-rooms" ? "page" : undefined}
                    className="ftd-dropdown-item"
                    onClick={handleNavAnchorClick(onOpenCleanRooms)}
                  >
                    <strong>Data Clean Rooms</strong>
                    <span>Compare audience overlap &amp; ad results without sharing raw lists</span>
                  </a>
                  <a
                    href="/living-history"
                    role="menuitem"
                    aria-current={view === "living-history" ? "page" : undefined}
                    className="ftd-dropdown-item"
                    onClick={handleNavAnchorClick(onOpenLivingHistory)}
                  >
                    <strong>Living History App</strong>
                    <span>Free browser sidebar to search &amp; chat with your browsing history</span>
                  </a>
                  <a
                    href="/dashboard"
                    role="menuitem"
                    aria-current={view === "dashboard" ? "page" : undefined}
                    className="ftd-dropdown-item"
                    onClick={handleNavAnchorClick(onOpenDashboard)}
                  >
                    <strong>Site Owner Dashboard</strong>
                    <span>Manage your websites, Compliance Suite, analytics &amp; USDC payouts</span>
                  </a>
                </div>
              )}
            </div>

            <a
              href="/use-cases"
              className={`v2-nav-item ${view === "use-cases" ? "active" : ""}`}
              aria-current={view === "use-cases" ? "page" : undefined}
              onClick={handleNavAnchorClick(onOpenUseCases)}
            >
              Use Cases
            </a>

            <a
              href="/data-attacks"
              className={`v2-nav-item ${view === "anti-reconstruction" ? "active" : ""}`}
              aria-current={view === "anti-reconstruction" ? "page" : undefined}
              onClick={handleNavAnchorClick(onOpenAntiReconstruction)}
            >
              Data Attacks
            </a>

            <div className="ftd-dropdown" ref={howItWorksRef}>
              <button
                ref={howItWorksTriggerRef}
                type="button"
                className={`v2-nav-item ${howItWorksActive ? "active" : ""}`}
                aria-expanded={openMenu === "how-it-works"}
                aria-haspopup="menu"
                onClick={() => toggleMenu("how-it-works")}
              >
                How It Works ▾
              </button>
              {openMenu === "how-it-works" && (
                <div className="ftd-dropdown-menu" role="menu" onKeyDown={handleMenuArrowKey}>
                  {LEARN_DROPDOWN_ITEMS.map((item) => (
                    <a
                      key={item.topic}
                      href={learnTopicHash(item.topic)}
                      role="menuitem"
                      aria-current={view === "learn" && learnTopic === item.topic ? "page" : undefined}
                      className="ftd-dropdown-item"
                      onClick={handleNavAnchorClick(() => onOpenLearn(item.topic))}
                    >
                      <strong>{item.title}</strong>
                      <span>{item.subtitle}</span>
                    </a>
                  ))}
                </div>
              )}
            </div>

            <a
              href="/developers"
              className={`v2-nav-item ${view === "developers" ? "active" : ""}`}
              aria-current={view === "developers" ? "page" : undefined}
              onClick={handleNavAnchorClick(onOpenDevelopers)}
            >
              Developers
            </a>
          </nav>

          <div className="v2-nav-cta-group">
            {isSignedIn ? (
              <>
                <a
                  href="/dashboard"
                  aria-current={view === "dashboard" ? "page" : undefined}
                  className="v2-btn v2-btn-primary v2-btn-sm"
                  onClick={handleNavAnchorClick(onOpenDashboard)}
                  title={`Open Dashboard (${accountLabel})`}
                >
                  Dashboard
                </a>
                <button
                  type="button"
                  className="v2-btn v2-btn-outline v2-btn-sm"
                  onClick={() => { closeAllMenus(); onSignOut(); }}
                >
                  Sign Out
                </button>
              </>
            ) : (
              <>
                <a
                  href="/onboard"
                  aria-current={view === "onboard" ? "page" : undefined}
                  className="v2-btn v2-btn-outline v2-btn-sm"
                  onClick={handleNavAnchorClick(onOpenOnboard)}
                >
                  Connect Site
                </a>
                <button
                  type="button"
                  className="v2-btn v2-btn-primary v2-btn-sm"
                  onClick={() => { closeAllMenus(); onSignIn(); }}
                  data-testid="navbar-privy-login"
                >
                  {privyEnabled ? "Sign In" : "Connect Wallet"}
                </button>
              </>
            )}
          </div>

          <div className="ftd-mobile-header-actions">
            {isSignedIn ? (
              <a
                href="/dashboard"
                aria-current={view === "dashboard" ? "page" : undefined}
                className="v2-btn v2-btn-primary v2-btn-sm"
                onClick={handleNavAnchorClick(onOpenDashboard)}
              >
                Dashboard
              </a>
            ) : (
              <button
                type="button"
                className="v2-btn v2-btn-primary v2-btn-sm"
                onClick={() => { closeAllMenus(); onSignIn(); }}
                data-testid="mobile-privy-login"
              >
                {privyEnabled ? "Sign In" : "Connect"}
              </button>
            )}

            <button
              ref={mobileTriggerRef}
              type="button"
              className="ftd-hamburger-btn"
              aria-label={mobileMenuOpen ? "Close menu" : "Open menu"}
              aria-expanded={mobileMenuOpen}
              aria-controls="ftd-mobile-drawer"
              onClick={() => { setOpenMenu(null); setMobileMenuOpen((o) => !o); }}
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

      <nav id="ftd-mobile-drawer" className={`ftd-mobile-drawer ${mobileMenuOpen ? "is-open" : ""}`} aria-label="Mobile navigation">
        <div className="ftd-mobile-drawer-list">
          <a
            href="/"
            aria-current={view === "home" ? "page" : undefined}
            className={`ftd-mobile-link ${view === "home" ? "active" : ""}`}
            onClick={handleNavAnchorClick(onGoHome)}
          >
            Protocol Home
          </a>

          <div className="ftd-mobile-section-label">Products</div>
          <a
            href="/compliance"
            aria-current={view === "compliance" ? "page" : undefined}
            className={`ftd-mobile-link sub ${view === "compliance" ? "active" : ""}`}
            onClick={handleNavAnchorClick(onOpenComplianceProofs)}
          >
            Compliance Suite
          </a>
          <a
            href="/data-unions"
            aria-current={view === "data-unions" ? "page" : undefined}
            className={`ftd-mobile-link sub ${view === "data-unions" ? "active" : ""}`}
            onClick={handleNavAnchorClick(onOpenDataUnions)}
          >
            Live Data Unions
          </a>
          <a
            href="/private-unions"
            aria-current={view === "private-unions" ? "page" : undefined}
            className={`ftd-mobile-link sub ${view === "private-unions" ? "active" : ""}`}
            onClick={handleNavAnchorClick(onOpenPrivateUnions)}
          >
            Private Data Unions
          </a>
          <a
            href="/clean-rooms"
            aria-current={view === "clean-rooms" ? "page" : undefined}
            className={`ftd-mobile-link sub ${view === "clean-rooms" ? "active" : ""}`}
            onClick={handleNavAnchorClick(onOpenCleanRooms)}
          >
            Data Clean Rooms
          </a>
          <a
            href="/living-history"
            aria-current={view === "living-history" ? "page" : undefined}
            className={`ftd-mobile-link sub ${view === "living-history" ? "active" : ""}`}
            onClick={handleNavAnchorClick(onOpenLivingHistory)}
          >
            Living History App
          </a>
          <a
            href="/dashboard"
            aria-current={view === "dashboard" ? "page" : undefined}
            className={`ftd-mobile-link sub ${view === "dashboard" ? "active" : ""}`}
            onClick={handleNavAnchorClick(onOpenDashboard)}
          >
            Site Owner Dashboard
          </a>

          <a
            href="/use-cases"
            aria-current={view === "use-cases" ? "page" : undefined}
            className={`ftd-mobile-link ${view === "use-cases" ? "active" : ""}`}
            onClick={handleNavAnchorClick(onOpenUseCases)}
          >
            Use Cases &amp; Earnings Calculator
          </a>
          <a
            href="/data-attacks"
            aria-current={view === "anti-reconstruction" ? "page" : undefined}
            className={`ftd-mobile-link ${view === "anti-reconstruction" ? "active" : ""}`}
            onClick={handleNavAnchorClick(onOpenAntiReconstruction)}
          >
            Data Attacks
          </a>

          <div className="ftd-mobile-section-label">How It Works</div>
          {LEARN_DROPDOWN_ITEMS.map((item) => (
            <a
              key={item.topic}
              href={learnTopicHash(item.topic)}
              aria-current={view === "learn" && learnTopic === item.topic ? "page" : undefined}
              className={`ftd-mobile-link sub ${view === "learn" && learnTopic === item.topic ? "active" : ""}`}
              onClick={handleNavAnchorClick(() => onOpenLearn(item.topic))}
            >
              {item.mobileLabel}
            </a>
          ))}

          <a
            href="/developers"
            aria-current={view === "developers" ? "page" : undefined}
            className={`ftd-mobile-link ${view === "developers" ? "active" : ""}`}
            onClick={handleNavAnchorClick(onOpenDevelopers)}
          >
            Developers
          </a>

          <div style={{ marginTop: "12px", display: "flex", gap: "8px", flexWrap: "wrap" }}>
            {isSignedIn ? (
              <>
                <a
                  href="/dashboard"
                  aria-current={view === "dashboard" ? "page" : undefined}
                  className="v2-btn v2-btn-primary v2-btn-sm"
                  style={{ flex: 1 }}
                  onClick={handleNavAnchorClick(onOpenDashboard)}
                  title={`Open Dashboard (${accountLabel})`}
                >
                  Dashboard
                </a>
                <button
                  type="button"
                  className="v2-btn v2-btn-outline v2-btn-sm"
                  style={{ flex: 1 }}
                  onClick={() => { closeAllMenus(); onSignOut(); }}
                >
                  Sign Out
                </button>
              </>
            ) : (
              <>
                <a
                  href="/onboard"
                  aria-current={view === "onboard" ? "page" : undefined}
                  className="v2-btn v2-btn-gold v2-btn-sm"
                  style={{ flex: 1 }}
                  onClick={handleNavAnchorClick(onOpenOnboard)}
                >
                  Connect Site
                </a>
                <button
                  type="button"
                  className="v2-btn v2-btn-primary v2-btn-sm"
                  style={{ flex: 1 }}
                  onClick={() => { closeAllMenus(); onSignIn(); }}
                >
                  {privyEnabled ? "Sign In" : "Connect Wallet"}
                </button>
              </>
            )}
          </div>
        </div>
      </nav>
    </>
  );
}
