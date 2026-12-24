import React, { useEffect, useRef } from "react";
import { LearnTopic } from "./LearnPages";
import { ViewMode } from "../lib/types";
import { truncateAddress } from "../lib/format";

interface NavbarProps {
  view: ViewMode;
  learnTopic: LearnTopic;
  learnMenuOpen: boolean;
  setLearnMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
  enterpriseMenuOpen: boolean;
  setEnterpriseMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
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
    subtitle: "Plain-English 4-stage protocol overview",
    mobileLabel: "How It Works",
  },
  {
    topic: "data-unions",
    title: "Data Unions & O(1) Payouts",
    subtitle: "Solana Mainnet-Beta pools + split simulator",
    mobileLabel: "Data Unions & O(1) Payouts",
  },
  {
    topic: "privacy-defradb",
    title: "Privacy & Source defradb.rs",
    subtitle: "Browser firewall, AES-256-GCM vault & CRDT sync",
    mobileLabel: "Privacy & Source defradb.rs",
  },
  {
    topic: "ecosystem",
    title: "Ecosystem & Comment Protocol",
    subtitle: "Panorama Protocol Ads, Streamy & Top News",
    mobileLabel: "Ecosystem & Comment Protocol",
  },
  {
    topic: "roadmap",
    title: "Protocol Roadmap",
    subtitle: "Mainnet phases & multi-chain settlement upgrades",
    mobileLabel: "Roadmap",
  },
];

export function Navbar({
  view,
  learnTopic,
  learnMenuOpen,
  setLearnMenuOpen,
  enterpriseMenuOpen,
  setEnterpriseMenuOpen,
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
  const dropdownRef = useRef<HTMLDivElement | null>(null);
  const enterpriseRef = useRef<HTMLDivElement | null>(null);
  const learnTriggerRef = useRef<HTMLButtonElement | null>(null);
  const enterpriseTriggerRef = useRef<HTMLButtonElement | null>(null);
  const mobileTriggerRef = useRef<HTMLButtonElement | null>(null);
  const isSignedIn = Boolean(authenticated || solanaWallet || evmWallet);

  const closeAllMenus = () => {
    setLearnMenuOpen(false);
    setEnterpriseMenuOpen(false);
    setMobileMenuOpen(false);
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
    if (!learnMenuOpen && !enterpriseMenuOpen && !mobileMenuOpen) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        const returnToEnterprise = enterpriseMenuOpen;
        const returnToLearn = learnMenuOpen;
        const returnToMobile = mobileMenuOpen;
        setLearnMenuOpen(false);
        setEnterpriseMenuOpen(false);
        setMobileMenuOpen(false);
        if (returnToEnterprise) enterpriseTriggerRef.current?.focus();
        else if (returnToLearn) learnTriggerRef.current?.focus();
        else if (returnToMobile) mobileTriggerRef.current?.focus();
      }
    }
    function handleMouseDown(e: MouseEvent) {
      if (learnMenuOpen && dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setLearnMenuOpen(false);
      }
      if (enterpriseMenuOpen && enterpriseRef.current && !enterpriseRef.current.contains(e.target as Node)) {
        setEnterpriseMenuOpen(false);
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("mousedown", handleMouseDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("mousedown", handleMouseDown);
    };
  }, [learnMenuOpen, enterpriseMenuOpen, mobileMenuOpen, setLearnMenuOpen, setEnterpriseMenuOpen, setMobileMenuOpen]);

  const accountLabel = userEmail
    ? `${userEmail.split("@")[0].slice(0, 12)}${hasBearerJwt ? " ✓" : ""}`
    : solanaWallet
    ? `SOL ${truncateAddress(solanaWallet, 4, 4)}${hasBearerJwt ? " ✓" : ""}`
    : `ETH ${truncateAddress(evmWallet, 5, 3)}${hasBearerJwt ? " ✓" : ""}`;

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
                {nodeOnline ? "Solana Mainnet · 100% USDC" : "Solana Mainnet-Beta"}
              </span>
            </span>
          </button>

          <nav className="v2-nav-links" aria-label="Primary navigation">
            <button
              type="button"
              className={`v2-nav-item ${view === "home" ? "active" : ""}`}
              onClick={() => { closeAllMenus(); onGoHome(); }}
            >
              Protocol
            </button>

            <button
              type="button"
              className={`v2-nav-item ${view === "data-unions" ? "active" : ""}`}
              onClick={() => { closeAllMenus(); onOpenDataUnions(); }}
            >
              Data Unions
            </button>

            <button
              type="button"
              className={`v2-nav-item ${view === "use-cases" ? "active" : ""}`}
              onClick={() => { closeAllMenus(); onOpenUseCases(); }}
            >
              Use Cases
            </button>

            <button
              type="button"
              className={`v2-nav-item ${view === "living-history" ? "active" : ""}`}
              onClick={() => { closeAllMenus(); onOpenLivingHistory(); }}
            >
              Living History
            </button>

            <div className="ftd-dropdown" ref={enterpriseRef}>
              <button
                ref={enterpriseTriggerRef}
                type="button"
                className={`v2-nav-item ${view === "private-unions" || view === "clean-rooms" || view === "compliance" ? "active" : ""}`}
                aria-expanded={enterpriseMenuOpen}
                aria-haspopup="menu"
                onClick={() => {
                  setLearnMenuOpen(false);
                  setEnterpriseMenuOpen((o) => !o);
                }}
              >
                Enterprise ▾
              </button>
              {enterpriseMenuOpen && (
                <div className="ftd-dropdown-menu" role="menu" onKeyDown={handleMenuArrowKey}>
                  <button
                    type="button"
                    role="menuitem"
                    className="ftd-dropdown-item"
                    onClick={() => { closeAllMenus(); onOpenPrivateUnions(); }}
                  >
                    <strong>Private Data Unions</strong>
                    <span>Invite-only permissioned co-ops &amp; allowlists (USDC)</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="ftd-dropdown-item"
                    onClick={() => { closeAllMenus(); onOpenCleanRooms(); }}
                  >
                    <strong>Data Clean Rooms</strong>
                    <span>Zero-row overlap, attribution &amp; k-anon compute</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="ftd-dropdown-item"
                    onClick={() => { closeAllMenus(); onOpenComplianceProofs(); }}
                  >
                    <strong>Compliance Proofs</strong>
                    <span>GDPR, CCPA, EU AI Act &amp; Smart Contact Lists</span>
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
              className={`v2-nav-item ${view === "developers" ? "active" : ""}`}
              onClick={() => { closeAllMenus(); onOpenDevelopers(); }}
            >
              Docs
            </button>

            <div className="ftd-dropdown" ref={dropdownRef}>
              <button
                ref={learnTriggerRef}
                type="button"
                className={`v2-nav-item ${view === "learn" ? "active" : ""}`}
                aria-expanded={learnMenuOpen}
                aria-haspopup="menu"
                onClick={() => {
                  setEnterpriseMenuOpen(false);
                  setLearnMenuOpen((o) => !o);
                }}
              >
                Learn ▾
              </button>
              {learnMenuOpen && (
                <div className="ftd-dropdown-menu" role="menu" onKeyDown={handleMenuArrowKey}>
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

            <button
              type="button"
              className={`v2-nav-item ${view === "dashboard" ? "active" : ""}`}
              onClick={() => { closeAllMenus(); onOpenDashboard(); }}
            >
              Dashboard
            </button>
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
              onClick={() => { setLearnMenuOpen(false); setEnterpriseMenuOpen(false); setMobileMenuOpen((o) => !o); }}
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
            onClick={onGoHome}
          >
            Protocol Home
          </button>
          <button
            type="button"
            className={`ftd-mobile-link ${view === "data-unions" ? "active" : ""}`}
            onClick={onOpenDataUnions}
          >
            Live Data Unions (Subscribe &amp; Query)
          </button>
          <button
            type="button"
            className={`ftd-mobile-link ${view === "use-cases" ? "active" : ""}`}
            onClick={onOpenUseCases}
          >
            Use Cases &amp; Revenue Calculator
          </button>
          <button
            type="button"
            className={`ftd-mobile-link ${view === "living-history" ? "active" : ""}`}
            onClick={onOpenLivingHistory}
          >
            Living History (Light Node Program)
          </button>
          <div className="ftd-mobile-section-label">Enterprise Marketplace</div>
          <button
            type="button"
            className={`ftd-mobile-link sub ${view === "private-unions" ? "active" : ""}`}
            onClick={onOpenPrivateUnions}
          >
            Private Data Unions (Invite-Only)
          </button>
          <button
            type="button"
            className={`ftd-mobile-link sub ${view === "clean-rooms" ? "active" : ""}`}
            onClick={onOpenCleanRooms}
          >
            Enterprise Data Clean Rooms
          </button>
          <button
            type="button"
            className={`ftd-mobile-link sub ${view === "compliance" ? "active" : ""}`}
            onClick={onOpenComplianceProofs}
          >
            Compliance Proofs &amp; Smart Contacts
          </button>
          <button
            type="button"
            className={`ftd-mobile-link ${view === "anti-reconstruction" ? "active" : ""}`}
            onClick={onOpenAntiReconstruction}
          >
            Data Attacks
          </button>
          <button
            type="button"
            className={`ftd-mobile-link ${view === "developers" ? "active" : ""}`}
            onClick={onOpenDevelopers}
          >
            Developer Docs &amp; Sandbox
          </button>
          <button
            type="button"
            className={`ftd-mobile-link ${view === "dashboard" ? "active" : ""}`}
            onClick={onOpenDashboard}
          >
            Publisher Dashboard
          </button>

          <div className="ftd-mobile-section-label">Learn</div>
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

          <div style={{ marginTop: "12px", display: "flex", gap: "8px", flexWrap: "wrap" }}>
            <button
              type="button"
              className="v2-btn v2-btn-gold v2-btn-sm"
              style={{ flex: 1 }}
              onClick={onOpenOnboard}
            >
              Connect Website
            </button>
            {isSignedIn ? (
              <button
                type="button"
                className="v2-btn v2-btn-outline v2-btn-sm"
                style={{ flex: 1 }}
                onClick={() => {
                  setMobileMenuOpen(false);
                  onSignOut();
                }}
              >
                Sign Out
              </button>
            ) : (
              <button
                type="button"
                className="v2-btn v2-btn-primary v2-btn-sm"
                style={{ flex: 1 }}
                onClick={() => {
                  setMobileMenuOpen(false);
                  onSignIn();
                }}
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
