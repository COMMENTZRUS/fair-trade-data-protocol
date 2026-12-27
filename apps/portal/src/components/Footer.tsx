import React from "react";
import { LearnTopic } from "./LearnPages";
import { LegalTopic } from "./LegalPages";
import { SOLANA_MAINNET_PROGRAMS } from "../lib/constants";
import { CHROME_STORE_URL, FIREFOX_STORE_URL } from "./BrowserDownloadButtons";

interface FooterProps {
  githubUrl: string;
  onGoHome: () => void;
  onOpenDataUnions?: () => void;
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
            <button type="button" className="v2-footer-link" onClick={onGoHome}>Home Overview</button>
            {onOpenDataUnions && (
              <button type="button" className="v2-footer-link" onClick={onOpenDataUnions}>
                Live Data Unions
              </button>
            )}
            <button type="button" className="v2-footer-link" onClick={onOpenPrivateUnions}>Private Data Unions</button>
            <button type="button" className="v2-footer-link" onClick={onOpenCleanRooms}>Data Clean Rooms</button>
            <button type="button" className="v2-footer-link" onClick={onOpenLivingHistory}>Living History App</button>
            {onOpenComplianceProofs && (
              <button type="button" className="v2-footer-link" onClick={onOpenComplianceProofs}>
                Compliance Suite (Free Tier)
              </button>
            )}
            <button type="button" className="v2-footer-link" onClick={onOpenOnboard}>Connect Your Website</button>
            <button type="button" className="v2-footer-link" onClick={onOpenDashboard}>Site Owner Dashboard</button>
          </div>

          <div>
            <div className="v2-footer-heading">Learn &amp; Security</div>
            <button type="button" className="v2-footer-link" onClick={onOpenUseCases}>Use Cases &amp; Calculator</button>
            <button type="button" className="v2-footer-link" onClick={onOpenAntiReconstruction}>Data Attacks</button>
            <button type="button" className="v2-footer-link" onClick={() => onOpenLearn("how-it-works")}>How It Works</button>
            <button type="button" className="v2-footer-link" onClick={() => onOpenLearn("data-unions")}>Data Unions Guide</button>
            <button type="button" className="v2-footer-link" onClick={() => onOpenLearn("privacy-defradb")}>Privacy &amp; Vault Storage</button>
            <button type="button" className="v2-footer-link" onClick={() => onOpenLearn("roadmap")}>Protocol Roadmap</button>
            <a className="v2-footer-link" href={CHROME_STORE_URL} target="_blank" rel="noopener noreferrer">
              Chrome / Brave Store ↗
            </a>
            <a className="v2-footer-link" href={FIREFOX_STORE_URL} target="_blank" rel="noopener noreferrer">
              Firefox Add-ons ↗
            </a>
          </div>

          <div>
            <div className="v2-footer-heading">Developers &amp; Legal</div>
            <button type="button" className="v2-footer-link" onClick={onOpenDevelopers}>Developer Docs &amp; Sandbox</button>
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
            <button type="button" className="v2-footer-link" onClick={() => onOpenLegal("privacy")}>
              Privacy Policy
            </button>
            <button type="button" className="v2-footer-link" onClick={() => onOpenLegal("terms")}>
              Terms of Service
            </button>
            <button type="button" className="v2-footer-link" onClick={() => onOpenLegal("cookies")}>
              Cookie &amp; Data Notice
            </button>
            <button type="button" className="v2-footer-link" onClick={() => onOpenLegal("security")}>
              Security &amp; Audit Disclosure
            </button>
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
