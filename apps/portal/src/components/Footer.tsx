import React from "react";
import { LearnTopic } from "./LearnPages";
import { LegalTopic } from "./LegalPages";
import { SOLANA_MAINNET_PROGRAMS } from "../lib/constants";
import { CHROME_STORE_URL, FIREFOX_STORE_URL } from "./BrowserDownloadButtons";

interface FooterProps {
  githubUrl: string;
  onGoHome: () => void;
  onOpenDataUnions?: () => void;
  onOpenDataFeedsPricing?: () => void;
  onOpenUseCases: () => void;
  onOpenLivingHistory: () => void;
  onOpenPrivateUnions: () => void;
  onOpenCleanRooms: () => void;
  onOpenComplianceProofs?: () => void;
  onOpenAntiReconstruction: () => void;
  onOpenOnboard: () => void;
  onOpenDashboard: () => void;
  onOpenLearn: (topic: LearnTopic) => void;
  onOpenDevelopers: () => void;
  onOpenLegal: (topic: LegalTopic) => void;
}

export function Footer({
  githubUrl,
  onGoHome,
  onOpenDataUnions,
  onOpenDataFeedsPricing,
  onOpenUseCases,
  onOpenLivingHistory,
  onOpenPrivateUnions,
  onOpenCleanRooms,
  onOpenComplianceProofs,
  onOpenAntiReconstruction,
  onOpenOnboard,
  onOpenDashboard,
  onOpenLearn,
  onOpenDevelopers,
  onOpenLegal,
}: FooterProps) {
  const handleFooterLinkClick =
    (onNavigate: () => void) => (e: React.MouseEvent<HTMLAnchorElement>) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      onNavigate();
    };

  return (
    <footer id="contact" className="v2-footer">
      <div className="v2-container">
        <div className="v2-footer-grid">
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 14 }}>
              <img
                src="/images/hero-logo.png"
                alt="Fair Trade Data Foundation"
                style={{
                  width: 48,
                  height: 48,
                  borderRadius: 11,
                  border: "1px solid rgba(104, 199, 189, 0.35)",
                }}
              />
              <div>
                <div style={{ fontFamily: "var(--ftd-font-display)", fontSize: "1.08rem", fontWeight: 600 }}>
                  Fair Trade Data Foundation
                </div>
                <div style={{ fontSize: "0.76rem", color: "#8ee0d6" }}>
                  Open-Source Privacy-First Web Data
                </div>
              </div>
            </div>
            <p style={{ fontSize: "0.88rem", lineHeight: 1.62, color: "rgba(235, 245, 250, 0.78)", maxWidth: 370, marginBottom: 14 }}>
              Helping websites, newsrooms, and creators earn fair value from anonymous web trends —
              while keeping personal info locked away. Settled 100% in digital US Dollars (USDC) with
              no special tokens to buy.
            </p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              <span className="v2-pill dark-live">● Live Today</span>
              <span className="v2-pill" style={{ background: "rgba(228, 156, 48, 0.16)", color: "#fde68a", borderColor: "rgba(228, 156, 48, 0.35)" }}>
                96.5% Websites / 3.5% Foundation
              </span>
            </div>
          </div>

          <div>
            <div className="v2-footer-heading">Data Unions &amp; Products</div>
            <a className="v2-footer-link" href="/" onClick={handleFooterLinkClick(onGoHome)}>Home Overview</a>
            {onOpenDataUnions && (
              <a className="v2-footer-link" href="/data-unions" onClick={handleFooterLinkClick(onOpenDataUnions)}>
                Live Data Unions
              </a>
            )}
            {onOpenDataFeedsPricing && (
              <a className="v2-footer-link" href="/data-feeds-pricing" onClick={handleFooterLinkClick(onOpenDataFeedsPricing)}>
                Data Feeds &amp; Pricing
              </a>
            )}
            <a className="v2-footer-link" href="/private-unions" onClick={handleFooterLinkClick(onOpenPrivateUnions)}>Private Data Unions</a>
            <a className="v2-footer-link" href="/clean-rooms" onClick={handleFooterLinkClick(onOpenCleanRooms)}>Data Clean Rooms</a>
            <a className="v2-footer-link" href="/living-history" onClick={handleFooterLinkClick(onOpenLivingHistory)}>Living History App</a>
            {onOpenComplianceProofs && (
              <a className="v2-footer-link" href="/compliance" onClick={handleFooterLinkClick(onOpenComplianceProofs)}>
                Compliance Suite (Free Tier)
              </a>
            )}
            <a className="v2-footer-link" href="/onboard" onClick={handleFooterLinkClick(onOpenOnboard)}>Connect Your Website</a>
            <a className="v2-footer-link" href="/dashboard" onClick={handleFooterLinkClick(onOpenDashboard)}>Site Owner Dashboard</a>
          </div>

          <div>
            <div className="v2-footer-heading">Learn &amp; Security</div>
            <a className="v2-footer-link" href="/use-cases" onClick={handleFooterLinkClick(onOpenUseCases)}>Use Cases &amp; Calculator</a>
            <a className="v2-footer-link" href="/data-attacks" onClick={handleFooterLinkClick(onOpenAntiReconstruction)}>Data Attacks</a>
            <a className="v2-footer-link" href="/how-it-works" onClick={handleFooterLinkClick(() => onOpenLearn("how-it-works"))}>How It Works</a>
            <a className="v2-footer-link" href="/light-nodes" onClick={handleFooterLinkClick(() => onOpenLearn("light-nodes"))}>Light Node Program</a>
            <a className="v2-footer-link" href="/data-unions-guide" onClick={handleFooterLinkClick(() => onOpenLearn("data-unions"))}>Data Unions Guide</a>
            <a className="v2-footer-link" href="/privacy-defradb" onClick={handleFooterLinkClick(() => onOpenLearn("privacy-defradb"))}>Privacy &amp; Vault Storage</a>
            <a className="v2-footer-link" href="/roadmap" onClick={handleFooterLinkClick(() => onOpenLearn("roadmap"))}>Protocol Roadmap</a>
            <a className="v2-footer-link" href={CHROME_STORE_URL} target="_blank" rel="noopener noreferrer">
              Chrome / Brave Store ↗
            </a>
            <a className="v2-footer-link" href={FIREFOX_STORE_URL} target="_blank" rel="noopener noreferrer">
              Firefox Add-ons ↗
            </a>
          </div>

          <div>
            <div className="v2-footer-heading">Developers &amp; Legal</div>
            <a className="v2-footer-link" href="/developers" onClick={handleFooterLinkClick(onOpenDevelopers)}>Developer Docs &amp; Sandbox</a>
            <a className="v2-footer-link" href="/.well-known/agent.json" target="_blank" rel="noopener noreferrer">
              /.well-known/agent.json ↗
            </a>
            <a className="v2-footer-link" href="/llms.txt" target="_blank" rel="noopener noreferrer">
              /llms.txt ↗
            </a>
            <a className="v2-footer-link" href={githubUrl} target="_blank" rel="noopener noreferrer">
              GitHub Open Source (MIT) ↗
            </a>
            <a className="v2-footer-link" href={SOLANA_MAINNET_PROGRAMS.adminUnion.solscanUrl} target="_blank" rel="noopener noreferrer">
              Solscan Mainnet ↗
            </a>
            <a className="v2-footer-link" href="/privacy" onClick={handleFooterLinkClick(() => onOpenLegal("privacy"))}>
              Privacy Policy
            </a>
            <a className="v2-footer-link" href="/terms" onClick={handleFooterLinkClick(() => onOpenLegal("terms"))}>
              Terms of Service
            </a>
            <a className="v2-footer-link" href="/cookies" onClick={handleFooterLinkClick(() => onOpenLegal("cookies"))}>
              Cookie &amp; Data Notice
            </a>
            <a className="v2-footer-link" href="/security" onClick={handleFooterLinkClick(() => onOpenLegal("security"))}>
              Security &amp; Audit Disclosure
            </a>
            <a className="v2-footer-link" href="/dpa" onClick={handleFooterLinkClick(() => onOpenLegal("dpa"))}>
              Enterprise DPA &amp; Security Q&amp;A
            </a>
          </div>
        </div>

        <div className="v2-footer-bottom">
          <div>
            © {new Date().getFullYear()} Fair Trade Data Foundation · fairtradedata.org · Open Source (MIT / Apache-2.0)
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <img
              src="/images/footer-emblem.webp"
              alt="Fair Trade Data Scale Emblem"
              style={{ width: 28, height: 28, borderRadius: 6, opacity: 0.9 }}
            />
            <span>Direct US Dollar (USDC) Payouts · Zero Personal Info Shared</span>
          </div>
        </div>
      </div>
    </footer>
  );
}
