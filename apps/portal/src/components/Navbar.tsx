import React, { useEffect, useRef, useState } from "react";
import { LearnTopic } from "./LearnPages";
import { ViewMode } from "../lib/types";
import { truncateAddress } from "../lib/format";

type OpenMenu = "data-unions" | "products" | "docs" | null;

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
  nodeOnline = true,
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

  const dataUnionsRef = useRef<HTMLDivElement | null>(null);
  const productsRef = useRef<HTMLDivElement | null>(null);
  const docsRef = useRef<HTMLDivElement | null>(null);

  const dataUnionsTriggerRef = useRef<HTMLButtonElement | null>(null);
  const productsTriggerRef = useRef<HTMLButtonElement | null>(null);
  const docsTriggerRef = useRef<HTMLButtonElement | null>(null);
  const mobileTriggerRef = useRef<HTMLButtonElement | null>(null);

  const isSignedIn = Boolean(authenticated || solanaWallet || evmWallet);

  const closeAllMenus = () => {
    setOpenMenu(null);
    setMobileMenuOpen(false);
  };

  const toggleMenu = (menu: Exclude<OpenMenu, null>) => {
    setOpenMenu((prev) => (prev === menu ? null : menu));
  };

  const handleMenuArrowKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
    if (items.length === 0) return;
    const idx = items.indexOf(document.activeElement as HTMLButtonElement);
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
        if (previousMenu === "data-unions") dataUnionsTriggerRef.current?.focus();
        else if (previousMenu === "products") productsTriggerRef.current?.focus();
        else if (previousMenu === "docs") docsTriggerRef.current?.focus();
        else if (returnToMobile) mobileTriggerRef.current?.focus();
      }
    }
    function handleMouseDown(e: MouseEvent) {
      const target = e.target as Node;
      if (openMenu === "data-unions" && dataUnionsRef.current && !dataUnionsRef.current.contains(target)) {
        setOpenMenu(null);
      } else if (openMenu === "products" && productsRef.current && !productsRef.current.contains(target)) {
        setOpenMenu(null);
      } else if (openMenu === "docs" && docsRef.current && !docsRef.current.contains(target)) {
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

  const dataUnionsActive = view === "data-unions" || view === "private-unions" || view === "clean-rooms";
  const productsActive = view === "living-history" || view === "compliance" || view === "dashboard";
  const docsActive = view === "developers" || view === "learn";

  return (
    <>
      <header className="v2-navbar">
        <div className="v2-navbar-inner">
          <button
            type="button"
            className="v2-brand"
            aria-label="Fair Trade Data Protocol Home"
            onClick={() => { closeAllMenus(); onGoHome(); }}
          >
            <img src="/images/hero-logo.png" alt="Fair Trade Data Protocol" className="v2-brand-logo" />
            <span className="v2-brand-text">
              <span className="v2-brand-title">Fair Trade Data</span>
              <span className="v2-brand-sub">
                <span className="v2-live-dot" />
                {nodeOnline ? "Live · 100% US Dollars (USDC)" : "100% US Dollars (USDC)"}
              </span>
            </span>
          </button>

          <nav className="v2-nav-links" aria-label="Primary navigation">
            <div className="ftd-dropdown" ref={dataUnionsRef}>
              <button
                ref={dataUnionsTriggerRef}
                type="button"
                className={`v2-nav-item ${dataUnionsActive ? "active" : ""}`}
                aria-expanded={openMenu === "data-unions"}
                aria-haspopup="menu"
                onClick={() => toggleMenu("data-unions")}
              >
                Data Unions ▾
              </button>
              {openMenu === "data-unions" && (
                <div className="ftd-dropdown-menu" role="menu" onKeyDown={handleMenuArrowKey}>
                  <button
                    type="button"
                    role="menuitem"
                    className="ftd-dropdown-item"
                    onClick={() => { closeAllMenus(); onOpenDataUnions(); }}
                  >
                    <strong>Live Data Unions</strong>
                    <span>Browse live data pools, free previews, USDC passes &amp; bounties</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="ftd-dropdown-item"
                    onClick={() => { closeAllMenus(); onOpenPrivateUnions(); }}
                  >
                    <strong>Private Data Unions</strong>
                    <span>Invite-only data co-ops for vetted partners &amp; alliances</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="ftd-dropdown-item"
                    onClick={() => { closeAllMenus(); onOpenCleanRooms(); }}
                  >
                    <strong>Data Clean Rooms</strong>
                    <span>Compare audience overlap &amp; ad results without sharing raw lists</span>
                  </button>
                </div>
              )}
            </div>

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
                  <button
                    type="button"
                    role="menuitem"
                    className="ftd-dropdown-item"
                    onClick={() => { closeAllMenus(); onOpenLivingHistory(); }}
                  >
                    <strong>Living History App</strong>
                    <span>Free browser sidebar to search &amp; chat with your browsing history</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="ftd-dropdown-item"
                    onClick={() => { closeAllMenus(); onOpenComplianceProofs(); }}
                  >
                    <strong>Compliance Proofs &amp; Smart Lists</strong>
                    <span>Automatic GDPR, CCPA &amp; EU AI Act consent proofs + clean contact lists</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="ftd-dropdown-item"
                    onClick={() => { closeAllMenus(); onOpenDashboard(); }}
                  >
                    <strong>Publisher Dashboard</strong>
                    <span>Manage your websites, live analytics &amp; US Dollar (USDC) payouts</span>
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              className={`v2-nav-item ${view === "anti-reconstruction" ? "active" : ""}`}
              onClick={() => { closeAllMenus(); onOpenAntiReconstruction(); }}
            >
              Data Attacks
            </button>

            <button
              type="button"
              className={`v2-nav-item ${view === "use-cases" ? "active" : ""}`}
              onClick={() => { closeAllMenus(); onOpenUseCases(); }}
            >
              Use Cases
            </button>

            <div className="ftd-dropdown" ref={docsRef}>
              <button
                ref={docsTriggerRef}
                type="button"
                className={`v2-nav-item ${docsActive ? "active" : ""}`}
                aria-expanded={openMenu === "docs"}
                aria-haspopup="menu"
                onClick={() => toggleMenu("docs")}
              >
                Docs ▾
              </button>
              {openMenu === "docs" && (
                <div className="ftd-dropdown-menu" role="menu" onKeyDown={handleMenuArrowKey}>
                  <button
                    type="button"
                    role="menuitem"
                    className="ftd-dropdown-item"
                    onClick={() => { closeAllMenus(); onOpenDevelopers(); }}
                  >
                    <strong>Developer Docs &amp; Sandbox</strong>
                    <span>Code snippets, APIs, MCP tools &amp; interactive test console</span>
                  </button>
                  {LEARN_DROPDOWN_ITEMS.map((item) => (
                    <button
                      key={item.topic}
                      type="button"
                      role="menuitem"
                      className="ftd-dropdown-item"
                      onClick={() => { closeAllMenus(); onOpenLearn(item.topic); }}
                    >
                      <strong>{item.title}</strong>
                      <span>{item.subtitle}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </nav>

          <div className="v2-nav-cta-group">
            <button
              type="button"
              className="v2-btn v2-btn-outline v2-btn-sm"
              onClick={() => { closeAllMenus(); onOpenOnboard(); }}
            >
              Connect Site
            </button>

            {isSignedIn ? (
              <>
                <button
                  type="button"
                  className="v2-btn v2-btn-primary v2-btn-sm"
                  onClick={() => { closeAllMenus(); onOpenDashboard(); }}
                  title="Open your Live Data Union Dashboard"
                >
                  {accountLabel}
                </button>
                <button
                  type="button"
                  className="v2-nav-item"
                  style={{ fontSize: "0.78rem", padding: "6px 8px" }}
                  onClick={() => { closeAllMenus(); onSignOut(); }}
                >
                  Sign Out
                </button>
              </>
            ) : (
              <button
                type="button"
                className="v2-btn v2-btn-primary v2-btn-sm"
                onClick={() => { closeAllMenus(); onSignIn(); }}
                data-testid="navbar-privy-login"
              >
                {privyEnabled ? "Log In" : "Connect Wallet"}
              </button>
            )}
          </div>

          <div className="ftd-mobile-header-actions">
            {isSignedIn ? (
              <button type="button" className="v2-btn v2-btn-primary v2-btn-sm" onClick={() => { closeAllMenus(); onOpenDashboard(); }}>
                Dashboard
              </button>
            ) : (
              <button
                type="button"
                className="v2-btn v2-btn-primary v2-btn-sm"
                onClick={() => { closeAllMenus(); onSignIn(); }}
                data-testid="mobile-privy-login"
              >
                {privyEnabled ? "Log In" : "Connect"}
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
          <button
            type="button"
            className={`ftd-mobile-link ${view === "home" ? "active" : ""}`}
            onClick={() => { closeAllMenus(); onGoHome(); }}
          >
            Protocol Home
          </button>

          <div className="ftd-mobile-section-label">Data Unions</div>
          <button
            type="button"
            className={`ftd-mobile-link sub ${view === "data-unions" ? "active" : ""}`}
            onClick={() => { closeAllMenus(); onOpenDataUnions(); }}
          >
            Live Data Unions
          </button>
          <button
            type="button"
            className={`ftd-mobile-link sub ${view === "private-unions" ? "active" : ""}`}
            onClick={() => { closeAllMenus(); onOpenPrivateUnions(); }}
          >
            Private Data Unions
          </button>
          <button
            type="button"
            className={`ftd-mobile-link sub ${view === "clean-rooms" ? "active" : ""}`}
            onClick={() => { closeAllMenus(); onOpenCleanRooms(); }}
          >
            Data Clean Rooms
          </button>

          <div className="ftd-mobile-section-label">Products</div>
          <button
            type="button"
            className={`ftd-mobile-link sub ${view === "living-history" ? "active" : ""}`}
            onClick={() => { closeAllMenus(); onOpenLivingHistory(); }}
          >
            Living History App
          </button>
          <button
            type="button"
            className={`ftd-mobile-link sub ${view === "compliance" ? "active" : ""}`}
            onClick={() => { closeAllMenus(); onOpenComplianceProofs(); }}
          >
            Compliance Proofs &amp; Smart Lists
          </button>
          <button
            type="button"
            className={`ftd-mobile-link sub ${view === "dashboard" ? "active" : ""}`}
            onClick={() => { closeAllMenus(); onOpenDashboard(); }}
          >
            Publisher Dashboard
          </button>

          <button
            type="button"
            className={`ftd-mobile-link ${view === "anti-reconstruction" ? "active" : ""}`}
            onClick={() => { closeAllMenus(); onOpenAntiReconstruction(); }}
          >
            Data Attacks
          </button>
          <button
            type="button"
            className={`ftd-mobile-link ${view === "use-cases" ? "active" : ""}`}
            onClick={() => { closeAllMenus(); onOpenUseCases(); }}
          >
            Use Cases &amp; Earnings Calculator
          </button>

          <div className="ftd-mobile-section-label">Docs &amp; Guides</div>
          <button
            type="button"
            className={`ftd-mobile-link sub ${view === "developers" ? "active" : ""}`}
            onClick={() => { closeAllMenus(); onOpenDevelopers(); }}
          >
            Developer Docs &amp; Sandbox
          </button>
          {LEARN_DROPDOWN_ITEMS.map((item) => (
            <button
              key={item.topic}
              type="button"
              className={`ftd-mobile-link sub ${view === "learn" && learnTopic === item.topic ? "active" : ""}`}
              onClick={() => { closeAllMenus(); onOpenLearn(item.topic); }}
            >
              {item.mobileLabel}
            </button>
          ))}

          <div style={{ marginTop: "12px", display: "flex", gap: "8px", flexWrap: "wrap" }}>
            <button
              type="button"
              className="v2-btn v2-btn-gold v2-btn-sm"
              style={{ flex: 1 }}
              onClick={() => { closeAllMenus(); onOpenOnboard(); }}
            >
              Connect Website
            </button>
            {isSignedIn ? (
              <button
                type="button"
                className="v2-btn v2-btn-outline v2-btn-sm"
                style={{ flex: 1 }}
                onClick={() => { closeAllMenus(); onSignOut(); }}
              >
                Sign Out
              </button>
            ) : (
              <button
                type="button"
                className="v2-btn v2-btn-primary v2-btn-sm"
                style={{ flex: 1 }}
                onClick={() => { closeAllMenus(); onSignIn(); }}
              >
                {privyEnabled ? "Log In" : "Connect Wallet"}
              </button>
            )}
          </div>
        </div>
      </nav>
    </>
  );
}
