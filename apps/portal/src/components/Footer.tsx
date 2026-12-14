import React from "react";
import { LearnTopic } from "./LearnPages";
import { LegalTopic } from "./LegalPages";

interface FooterProps {
  githubUrl: string;
  onGoHome: () => void;
  onOpenOnboard: () => void;
  onOpenLearn: (topic: LearnTopic) => void;
  onOpenDevelopers: () => void;
  onOpenLegal: (topic: LegalTopic) => void;
}

export function Footer({
  githubUrl,
  onGoHome,
  onOpenOnboard,
  onOpenLearn,
  onOpenDevelopers,
  onOpenLegal,
}: FooterProps) {
  return (
    <footer id="contact" className="ftd-section ftd-section-dark">
      <div className="ftd-container">
        <div className="ftd-footer-grid">
          <div className="ftd-footer-nav">
            <div className="ftd-footer-brand">Fair Trade Data Foundation</div>
            <button type="button" className="ftd-footer-link" onClick={onGoHome}>
              I home
            </button>
            <button type="button" className="ftd-footer-link" onClick={onOpenOnboard}>
              I onboard your website
            </button>
            <button type="button" className="ftd-footer-link" onClick={() => onOpenLearn("how-it-works")}>
              I how it works
            </button>
            <button type="button" className="ftd-footer-link" onClick={() => onOpenLearn("user-journey")}>
              I b2b user journey
            </button>
            <button type="button" className="ftd-footer-link" onClick={() => onOpenLearn("data-unions")}>
              I data unions
            </button>
            <button type="button" className="ftd-footer-link" onClick={() => onOpenLearn("roadmap")}>
              I roadmap
            </button>
            <button type="button" className="ftd-footer-link" onClick={onOpenDevelopers}>
              I developer docs &amp; api
            </button>
            <a
              className="ftd-footer-link"
              href={githubUrl}
              target="_blank"
              rel="noreferrer"
              style={{ textDecoration: "none" }}
            >
              I github (mit open source)
            </a>
          </div>

          <div>
            <p className="ftd-footer-mission">
              The Fair Trade Data Foundation aims to develop a protocol that enables the ethical and
              equitable exchange of data, creating a transparent mechanism for tracking data
              production, consumption, and monetization across humans, bots, advertisers, and
              enterprises.
            </p>
            <p style={{ fontSize: "0.78rem", color: "var(--ftd-text-dark-muted)", marginTop: "1.1em", marginBottom: 0 }}>
              Fair Trade Data Protocol · Standalone Solana Mainnet-Beta Data Unions · Open HTTP API · Source Network defradb.rs (Apache-2.0 / MIT) · Zero PII Shared
            </p>
          </div>

          <div className="ftd-footer-emblem-wrap">
            <img
              src="/images/footer-emblem.webp"
              alt="Fair Trade Data Foundation Balance Scale Emblem"
              className="ftd-footer-emblem"
            />
          </div>
        </div>

        <div className="ftd-footer-legal-bar">
          <div className="ftd-footer-legal-copy">
            © {new Date().getFullYear()} Fair Trade Data Foundation · Open Source (MIT / Apache-2.0)
          </div>
          <nav className="ftd-footer-legal-links" aria-label="Legal and policy links">
            <button type="button" className="ftd-footer-legal-link" onClick={() => onOpenLegal("privacy")}>
              Privacy Policy
            </button>
            <button type="button" className="ftd-footer-legal-link" onClick={() => onOpenLegal("terms")}>
              Terms of Service
            </button>
            <button type="button" className="ftd-footer-legal-link" onClick={() => onOpenLegal("cookies")}>
              Cookie &amp; Data Notice
            </button>
            <button type="button" className="ftd-footer-legal-link" onClick={() => onOpenLegal("security")}>
              Security &amp; Disclosure
            </button>
            <a
              className="ftd-footer-legal-link"
              href="https://panoramaprotocol.com"
              target="_blank"
              rel="noreferrer"
            >
              Panorama Protocol
            </a>
          </nav>
        </div>
      </div>
    </footer>
  );
}
