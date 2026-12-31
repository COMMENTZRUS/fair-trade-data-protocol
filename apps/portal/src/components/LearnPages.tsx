import React, { useState } from "react";
import {
  DataUnionCoopDiagram,
  ProtocolFlowDiagram,
  RoadmapTimelineDiagram,
  UserJourneyDiagram,
} from "./Graphics";
import {
  DEVNET_E2E_PAYOUT_TX_URL,
  LIVE_ZK_VALIDIUM_PROOFS,
  SOLANA_DEVNET_PROGRAMS,
  SOLANA_MAINNET_PROGRAMS,
} from "../lib/constants";
import { LightNodeProgramPage } from "./LightNodeProgramPage";
import { PanoramaMark } from "./UnionFeedIcon";

export type LearnTopic =
  | "how-it-works"
  | "light-nodes"
  | "user-journey"
  | "data-unions"
  | "privacy-defradb"
  | "ecosystem"
  | "roadmap";

interface LearnProps {
  topic: LearnTopic;
  onSelectTopic: (t: LearnTopic) => void;
  onOpenOnboard: () => void;
}

const LEARN_TABS: Array<{ id: LearnTopic; label: string }> = [
  { id: "how-it-works", label: "How It Works" },
  { id: "light-nodes", label: "Light Node Program" },
  { id: "user-journey", label: "User Journey" },
  { id: "data-unions", label: "Data Unions & Splits" },
  { id: "privacy-defradb", label: "Privacy & Source DefraDB" },
  { id: "ecosystem", label: "Ecosystem & Comment Protocol" },
  { id: "roadmap", label: "Roadmap & Upgrades" },
];

const JOURNEY_STEPS = [
  {
    step: 1,
    short: "1. Website Sign-Up",
    badge: "STEP 1 · PERMISSIONLESS B2B ONBOARDING",
    title: "A Website With a Live Data Stream Signs Up on fairtradedata.org",
    publisherSees:
      "ApexSportsNews.com (a sports & fitness publisher with 250k monthly visitors) wants to monetize its behavioral audience signals ethically without handing user PII to ad-tech brokers. Their team visits fairtradedata.org/onboard, signs in with Email or Google (or connects Phantom/MetaMask), picks USDC on Solana or USDC on Ethereum, and creates their deployment in under 2 minutes — zero sales calls or gatekeepers.",
    underTheHood:
      "FTDP registers an isolated bytes32 deploymentId via POST /api/v1/deployments bound to the publisher's chosen USDC payout rail (canonical Solana USDC vault, with optional Ethereum USDC payout routing) and standard behavioral consent flags (Analytics, Ad Personalization, Data Union).",
    ledger: {
      piiStatus: "Zero PII collected or exposed",
      domainAndCors: "Deployment created · Ready for DNS TXT",
      unionShares: "0 shares (stream not started yet)",
      b2bRevenue: "$0.00 USDC",
      privacyGuarantee: "Isolated per-website encryption domain provisioned automatically.",
    },
  },
  {
    step: 2,
    short: "2. DNS TXT & Snippet",
    badge: "STEP 2 · 5-MINUTE INTEGRATION",
    title: "Publisher Adds One DNS TXT Record & Pastes the <head> Code Snippet",
    publisherSees:
      "ApexSportsNews.com enters apexsportsnews.com, copies one _ftdp-verify.apexsportsnews.com TXT record into their DNS registrar, clicks 'Verify DNS', and pastes the single <script src=\"https://fairtradedata.org/sdk/ftdp-snippet.js\"> tag into their website <head>.",
    underTheHood:
      "ftdp-node resolves the DNS TXT challenge via POST /api/v1/deployments/:id/domains/verify, immediately unlocks dynamic HTTPS CORS for https://apexsportsnews.com (and subdomains), and rejects spoofed browser Origin headers from unverified domains with 403.",
    ledger: {
      piiStatus: "Browser privacy firewall armed in <head>",
      domainAndCors: "apexsportsnews.com Verified ✓ · Dynamic CORS Active",
      unionShares: "Ready to meter live traffic",
      b2bRevenue: "$0.00 USDC",
      privacyGuarantee: "Only cryptographically DNS-verified HTTPS origins can stream into this deployment.",
    },
  },
  {
    step: 3,
    short: "3. Stream Behavioral Data",
    badge: "STEP 3 · PRIVACY FIREWALL + SOURCE DEFRADB.RS",
    title: "Behavioral Data Streams to the Data Union While PII Stays Locked Down",
    publisherSees:
      "As visitors browse running-shoe reviews, read marathon training guides, and interact with pages, ApexSportsNews.com automatically streams clean behavioral cohorts (topic affinity, scroll depth, click intent, locale) into the Sports & Lifestyle Data Union — with zero extra engineering.",
    underTheHood:
      "Before any packet leaves the visitor's browser, ftdp-snippet.js hard-drops passwords, credit cards/CVVs, SSNs, and auth/session cookies. On ftdp-node + Source Network defradb.rs, any personal fields (like email or name) are AES-256-GCM encrypted into the publisher's local-only FtdpPiiVault (hard-blocked from P2P replication). Only anonymized behavioral signals (FtdpAnonRecord) + Merkle Consent Proofs enter the Data Union.",
    ledger: {
      piiStatus: "Passwords/CVV DROPPED · Emails AES-256-GCM local-only",
      domainAndCors: "Streaming live into Source Network defradb.rs",
      unionShares: "1,400 shares metered (14% of Sports Union)",
      b2bRevenue: "$0.00 USDC (awaiting campaign settlement)",
      privacyGuarantee: "Zero raw PII ever enters the shared Data Union or touches advertiser systems.",
    },
  },
  {
    step: 4,
    short: "4. Panorama Protocol Ads",
    badge: "STEP 4 · PRIVACY-SAFE BEHAVIORAL TARGETING",
    title: "Advertisers on Panorama Protocol Target Behavioral Cohorts Privately",
    publisherSees:
      "Running-gear brands and media buyers on Panorama Protocol (panoramaprotocol.com) want high-intent behavioral targeting — such as 'active marathon & trail-running readers with >70% article scroll depth' — without relying on invasive third-party cookies or touching personal identities.",
    underTheHood:
      "Panorama Protocol's demand-side ad engine queries verified, anonymized behavioral segments gated by FTDP's Opt-In Consent Merkle Tree (AccessPermissions.canRead() == true) and privacy-safe Compute-to-Data jobs (POST /v1/compute/jobs). Advertisers pay $25,000 USDC directly into the Data Union's Solana Mainnet-Beta MultiSplitter contract.",
    ledger: {
      piiStatus: "100% PII-preserved — zero emails/names visible to advertisers",
      domainAndCors: "Merkle Consent Root & Access Grant Verified ✓",
      unionShares: "1,400 publisher shares locked at pre-deposit RPS",
      b2bRevenue: "$3,377.50 USDC accrued (14% of $24,125 publisher pool)",
      privacyGuarantee: "96.5% ($24,125) goes to participating websites; 3.5% ($875) funds FTDF public goods.",
    },
  },
  {
    step: 5,
    short: "5. Solana O(1) B2B Payout",
    badge: "STEP 5 · SOLANA MAINNET-BETA SETTLEMENT",
    title: "Publishers Claim Exact Pro-Rata Ad Revenue in One Constant-Time Tx",
    publisherSees:
      "Even if 500 new publisher websites join the Sports & Lifestyle Data Union next week, ApexSportsNews.com's accrued $3,377.50 USDC from Panorama Protocol campaigns is never diluted. Their finance team claims directly in USDC on Solana in under 1 second for < $0.001 in fees (or routes payouts to their Ethereum USDC wallet).",
    underTheHood:
      "FTDP's live Solana Mainnet-Beta USDC MultiSplitter (checked u128 fixed-point RPS scaled by 1e18) settles every publisher's USDC share in O(1) constant compute — zero loops over union members, zero retroactive dilution for late joiners, and zero opaque ad-tech intermediary cuts.",
    ledger: {
      piiStatus: "Zero PII ever left the publisher's encrypted vault",
      domainAndCors: "Settled in USDC on Solana Mainnet-Beta (5wHkEu...y8uK)",
      unionShares: "1,400 shares (continuing to accrue on new campaigns)",
      b2bRevenue: "$3,377.50 USDC claimed to Publisher Treasury ✓",
      privacyGuarantee: "Transparent on-chain USDC accounting — every dollar verifiable on Solscan Mainnet.",
    },
  },
  {
    step: 6,
    short: "6. Scale & Compliance",
    badge: "STEP 6 · RECURRING B2B REVENUE & AUDITABILITY",
    title: "Continuous Passive Revenue With Cryptographic Privacy Compliance",
    publisherSees:
      "ApexSportsNews.com continues streaming behavioral signals passively as more Panorama Protocol advertisers bid on the union. If the publisher ever pauses a category, updates regional consent rules, or chooses to self-host its own node, control is instant with zero vendor lock-in.",
    underTheHood:
      "Time-bounded buyer grants auto-expire via GrantExpirationReaper, Opt-In Merkle roots provide verifiable GDPR/CCPA consent audit trails, and any enterprise publisher can spin up its own sovereign ftdp-node + defradb.rs stack via Docker Compose.",
    ledger: {
      piiStatus: "End-to-end PII isolation enforced cryptographically",
      domainAndCors: "24/7 verified stream · Instant grant/consent control",
      unionShares: "Growing automatically with site traffic",
      b2bRevenue: "Recurring B2B ad-data revenue stream active ✓",
      privacyGuarantee: "Full compliance audit trail + zero middleman lock-in.",
    },
  },
];

/** Interactive 6-Step B2B Example User Journey Component */
function UserJourneyWalkthrough({
  onOpenOnboard,
}: {
  onOpenOnboard: () => void;
}) {
  const [stepIdx, setStepIdx] = useState(0);
  const current = JOURNEY_STEPS[stepIdx];

  return (
    <div>
      <span className="ftd-badge live">B2B EXAMPLE USER JOURNEY · PUBLISHER TO ADVERTISER</span>
      <h1 className="ftd-section-title" style={{ marginTop: "0.35em" }}>
        How a Website Monetizes Behavioral Data Without Exposing PII
      </h1>
      <p style={{ fontSize: "1.1rem", maxWidth: 860 }}>
        Follow a real B2B flow: <strong>ApexSportsNews.com</strong> (a website with a live
        behavioral data stream) signs up on <strong>fairtradedata.org</strong>, adds one DNS TXT
        record and <code>&lt;head&gt;</code> snippet, and streams PII-free behavioral cohorts into a
        Data Union that advertisers on{" "}
        <a
          href="https://panoramaprotocol.com"
          target="_blank"
          rel="noopener noreferrer"
          style={{ color: "var(--ftd-accent)", fontWeight: 600 }}
        >
          Panorama Protocol
        </a>{" "}
        use for privacy-preserving ad targeting.
      </p>

      {/* Interactive SVG Diagram Band */}
      <div
        className="ftd-card-box"
        style={{ margin: "1.4em 0", background: "#2B4150", borderColor: "#2B4150" }}
      >
        <div className="ftd-row ftd-between" style={{ marginBottom: "0.85em" }}>
          <strong style={{ color: "#FFFFFF" }}>
            Click Any Stage Below to Step Through the B2B Data Stream Flow
          </strong>
          <div className="ftd-row">
            <button
              type="button"
              className="ftd-btn ftd-btn-dark-outline ftd-btn-sm"
              disabled={stepIdx === 0}
              onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
            >
              ← Previous
            </button>
            <button
              type="button"
              className="ftd-btn ftd-btn-primary ftd-btn-sm"
              disabled={stepIdx === JOURNEY_STEPS.length - 1}
              onClick={() => setStepIdx((i) => Math.min(JOURNEY_STEPS.length - 1, i + 1))}
            >
              Next Step →
            </button>
          </div>
        </div>
        <UserJourneyDiagram activeStep={stepIdx} onSelectStep={setStepIdx} />
      </div>

      {/* Step Pill Selector */}
      <div className="ftd-pill-tabs" style={{ marginBottom: "1.2em" }}>
        {JOURNEY_STEPS.map((s, idx) => (
          <button
            key={s.step}
            type="button"
            className={`ftd-pill-tab ${idx === stepIdx ? "active" : ""}`}
            onClick={() => setStepIdx(idx)}
          >
            {s.short}
          </button>
        ))}
      </div>

      {/* Active Step Deep-Dive Card */}
      <div className="ftd-card-box" style={{ marginBottom: "1.5em" }}>
        <div className="ftd-row ftd-between" style={{ marginBottom: "0.4em" }}>
          <span className="ftd-badge solana">{current.badge}</span>
          <span className="mono" style={{ fontSize: "0.82rem", color: "var(--ftd-text-light-muted)" }}>
            Stage {current.step} of {JOURNEY_STEPS.length}
          </span>
        </div>
        <h2 style={{ fontSize: "1.6em", color: "var(--ftd-heading-light)", margin: "0.3em 0 0.9em" }}>
          {current.title}
        </h2>

        <div className="ftd-grid-2" style={{ marginBottom: "1.1em" }}>
          <div className="ftd-sub-box" style={{ background: "#FFFFFF" }}>
            <span className="ftd-badge live" style={{ marginBottom: "0.5em" }}>
              What the Business Sees (Plain English)
            </span>
            <p style={{ fontSize: "0.95rem", marginBottom: 0 }}>{current.publisherSees}</p>
          </div>

          <div className="ftd-sub-box" style={{ background: "#F3EEE3" }}>
            <span className="ftd-badge" style={{ marginBottom: "0.5em" }}>
              What FTDP &amp; Panorama Do Under the Hood
            </span>
            <p style={{ fontSize: "0.95rem", marginBottom: 0 }}>{current.underTheHood}</p>
          </div>
        </div>

        {/* Live B2B Privacy & Settlement State Ledger */}
        <div
          style={{
            background: "#2B4150",
            color: "#FFFFFF",
            borderRadius: 6,
            padding: "1em 1.2em",
          }}
        >
          <div
            style={{
              fontSize: "0.78rem",
              textTransform: "uppercase",
              letterSpacing: "0.08em",
              color: "#92BAD3",
              fontWeight: 600,
              marginBottom: "0.65em",
            }}
          >
            Live B2B Stream, Privacy &amp; Payout State at Step {current.step}
          </div>
          <div className="ftd-grid-2" style={{ gap: "0.75em" }}>
            <div>
              <div style={{ fontSize: "0.78rem", color: "rgba(255,255,255,0.7)" }}>Visitor PII Protection</div>
              <div className="mono" style={{ fontSize: "0.84rem", color: "#FFFFFF" }}>
                {current.ledger.piiStatus}
              </div>
            </div>
            <div>
              <div style={{ fontSize: "0.78rem", color: "rgba(255,255,255,0.7)" }}>Domain &amp; Protocol Status</div>
              <div className="mono" style={{ fontSize: "0.84rem", color: "#92BAD3" }}>
                {current.ledger.domainAndCors}
              </div>
            </div>
            <div>
              <div style={{ fontSize: "0.78rem", color: "rgba(255,255,255,0.7)" }}>Data Union Share Weight</div>
              <div className="mono" style={{ fontSize: "0.84rem", color: "#FFFFFF" }}>
                {current.ledger.unionShares}
              </div>
            </div>
            <div>
              <div style={{ fontSize: "0.78rem", color: "rgba(255,255,255,0.7)" }}>Publisher Revenue</div>
              <div className="mono" style={{ fontSize: "0.84rem", color: "#A9E8C4", fontWeight: 600 }}>
                {current.ledger.b2bRevenue}
              </div>
            </div>
          </div>
          <div
            style={{
              marginTop: "0.75em",
              paddingTop: "0.65em",
              borderTop: "1px solid rgba(146,186,211,0.25)",
              fontSize: "0.86rem",
              color: "rgba(255,255,255,0.88)",
            }}
          >
            <strong>Protocol Guarantee:</strong> {current.ledger.privacyGuarantee}
          </div>
        </div>
      </div>

      {/* Why Every B2B Stakeholder Wins */}
      <h2 style={{ fontSize: "1.55em", color: "var(--ftd-heading-light)", margin: "1.6em 0 0.65em" }}>
        Why Every Side Wins vs. Legacy Ad-Tech Brokers
      </h2>
      <div className="ftd-grid-3">
        <div className="ftd-card-box">
          <span className="ftd-badge live" style={{ marginBottom: "0.5em" }}>
            Websites &amp; Publishers
          </span>
          <h4>5-Minute Setup + New B2B Revenue</h4>
          <p style={{ fontSize: "0.9rem", color: "var(--ftd-text-light-muted)", marginBottom: 0 }}>
            Add one DNS TXT record and one <code>&lt;head&gt;</code> snippet to turn existing
            traffic streams into recurring Solana payouts — without selling out reader PII or
            bloating pages with third-party trackers.
          </p>
        </div>

        <div className="ftd-card-box">
          <span className="ftd-badge solana" style={{ marginBottom: "0.5em" }}>
            Panorama Protocol Advertisers
          </span>
          <h4>High-Intent Behavioral Targeting, Zero PII Risk</h4>
          <p style={{ fontSize: "0.9rem", color: "var(--ftd-text-light-muted)", marginBottom: 0 }}>
            Target verified, real-time behavioral cohorts across participating publishers via{" "}
            <a
              href="https://panoramaprotocol.com"
              target="_blank"
              rel="noopener noreferrer"
              style={{ color: "var(--ftd-accent)", fontWeight: 600 }}
            >
              Panorama Protocol
            </a>{" "}
            with cryptographic consent proofs and zero PII custody liability.
          </p>
        </div>

        <div className="ftd-card-box">
          <span className="ftd-badge" style={{ marginBottom: "0.5em" }}>
            Website Visitors
          </span>
          <h4>Privacy Preserved by Math, Not Policies</h4>
          <p style={{ fontSize: "0.9rem", color: "var(--ftd-text-light-muted)", marginBottom: 0 }}>
            Passwords, payment cards, and auth cookies are hard-dropped in-browser, and personal
            emails stay AES-256-GCM encrypted locally — visitors get relevant ads without PII ever
            reaching advertisers.
          </p>
        </div>
      </div>

      <div className="ftd-btn-group" style={{ marginTop: "1.8em" }}>
        <button type="button" className="ftd-btn ftd-btn-primary" onClick={onOpenOnboard}>
          Onboard Your Website Now (DNS + Snippet)
        </button>
        <a
          className="ftd-btn ftd-btn-outline"
          href="https://panoramaprotocol.com"
          target="_blank"
          rel="noopener noreferrer"
        >
          Explore Panorama Protocol
        </a>
        <a
          className="ftd-btn ftd-btn-outline"
          href={SOLANA_MAINNET_PROGRAMS.adminUnion.solscanUrl}
          target="_blank"
          rel="noopener noreferrer"
        >
          Inspect Live Solana Mainnet Program
        </a>
      </div>
    </div>
  );
}

/** Interactive O(1) Constant-Time MultiSplitter Simulator (B2B Publisher Data Union) */
function MultiSplitterSimulator() {
  const [poolRevenue, setPoolRevenue] = useState(0);
  const [apexShares, setApexShares] = useState(500);
  const [techShares, setTechShares] = useState(300);
  const [travelJoined, setTravelJoined] = useState(false);
  const [apexAccrued, setApexAccrued] = useState(0);
  const [techAccrued, setTechAccrued] = useState(0);
  const [travelAccrued, setTravelAccrued] = useState(0);
  const [ftdfTreasury, setFtdfTreasury] = useState(0);
  const [claimedTotal, setClaimedTotal] = useState(0);
  const [log, setLog] = useState<string[]>([
    "Data Union initialized with ApexSportsNews.com (500 shares), TechPulseDaily.io (300 shares), and 3.5% FTDF public-goods treasury.",
  ]);

  function dropPayment(amount: number) {
    const treasuryCut = amount * 0.035;
    const distributable = amount - treasuryCut;
    const totalShares = apexShares + techShares + (travelJoined ? 200 : 0);
    if (totalShares <= 0) return;
    const aGain = (distributable * apexShares) / totalShares;
    const bGain = (distributable * techShares) / totalShares;
    const cGain = travelJoined ? (distributable * 200) / totalShares : 0;

    setPoolRevenue((v) => v + amount);
    setFtdfTreasury((v) => v + treasuryCut);
    setApexAccrued((v) => v + aGain);
    setTechAccrued((v) => v + bGain);
    setTravelAccrued((v) => v + cGain);
    setLog((prev) => [
      `Panorama Protocol advertiser settled $${amount.toLocaleString()} USDC -> ApexSportsNews +$${aGain.toFixed(2)}, TechPulseDaily +$${bGain.toFixed(2)}${
        travelJoined ? `, TravelScout +$${cGain.toFixed(2)}` : ""
      }, FTDF +$${treasuryCut.toFixed(2)}.`,
      ...prev.slice(0, 4),
    ]);
  }

  function joinTravel() {
    if (travelJoined) return;
    setTravelJoined(true);
    setLog((prev) => [
      "TravelScout.co enrolled with 200 shares! Zero retroactive dilution: ApexSportsNews & TechPulseDaily keep 100% of past campaign revenue; TravelScout earns on all future Panorama campaigns.",
      ...prev.slice(0, 4),
    ]);
  }

  function claimAll() {
    const payout = apexAccrued + techAccrued + travelAccrued;
    if (payout <= 0) return;
    setClaimedTotal((v) => v + payout);
    setApexAccrued(0);
    setTechAccrued(0);
    setTravelAccrued(0);
    setLog((prev) => [
      `Publishers claimed $${payout.toFixed(2)} USDC in O(1) constant compute — zero loops over union websites.`,
      ...prev.slice(0, 4),
    ]);
  }

  return (
    <div className="ftd-card-box" style={{ marginTop: "1.5em" }}>
      <div className="ftd-row ftd-between" style={{ marginBottom: "0.75em" }}>
        <div>
          <span className="ftd-badge solana">Interactive B2B O(1) MultiSplitter Simulator</span>
          <h3 style={{ margin: "0.4em 0 0.2em" }}>Simulate a Panorama Ad Campaign Split</h3>
          <p style={{ fontSize: "0.9rem", color: "var(--ftd-text-light-muted)", marginBottom: 0 }}>
            Drop a Panorama Protocol advertiser payment, onboard a new website (TravelScout.co), and
            verify that existing publisher websites are never diluted.
          </p>
        </div>
        <div className="ftd-row">
          <button type="button" className="ftd-btn ftd-btn-primary ftd-btn-sm" onClick={() => dropPayment(25000)}>
            + Drop $25,000 Ad Spend
          </button>
          <button
            type="button"
            className="ftd-btn ftd-btn-outline ftd-btn-sm"
            disabled={travelJoined}
            onClick={joinTravel}
          >
            {travelJoined ? "TravelScout.co Enrolled (200 shares)" : "+ Onboard New Site (TravelScout.co)"}
          </button>
          <button type="button" className="ftd-btn ftd-btn-outline ftd-btn-sm" onClick={claimAll}>
            Claim Publisher Payouts
          </button>
        </div>
      </div>

      <div className="ftd-grid-2" style={{ marginTop: "1em" }}>
        <div className="ftd-sub-box">
          <div className="ftd-row ftd-between" style={{ marginBottom: "0.6em" }}>
            <strong>ApexSportsNews.com (Publisher)</strong>
            <span className="mono" style={{ color: "var(--ftd-heading-light)", fontWeight: 600 }}>
              Claimable: ${apexAccrued.toFixed(2)}
            </span>
          </div>
          <label className="ftd-row" style={{ fontSize: "0.85rem" }}>
            <span>Shares: {apexShares}</span>
            <input
              type="range"
              min={100}
              max={1000}
              step={50}
              value={apexShares}
              onChange={(e) => setApexShares(Number(e.target.value))}
              style={{ flex: 1 }}
            />
          </label>

          <div className="ftd-row ftd-between" style={{ margin: "0.9em 0 0.6em" }}>
            <strong>TechPulseDaily.io (Publisher)</strong>
            <span className="mono" style={{ color: "var(--ftd-heading-light)", fontWeight: 600 }}>
              Claimable: ${techAccrued.toFixed(2)}
            </span>
          </div>
          <label className="ftd-row" style={{ fontSize: "0.85rem" }}>
            <span>Shares: {techShares}</span>
            <input
              type="range"
              min={100}
              max={1000}
              step={50}
              value={techShares}
              onChange={(e) => setTechShares(Number(e.target.value))}
              style={{ flex: 1 }}
            />
          </label>

          {travelJoined && (
            <div className="ftd-row ftd-between" style={{ marginTop: "0.9em", paddingTop: "0.6em", borderTop: "1px solid var(--ftd-border-light)" }}>
              <strong>TravelScout.co (Newly Onboarded • 200 shares)</strong>
              <span className="mono" style={{ color: "#166534", fontWeight: 600 }}>
                Claimable: ${travelAccrued.toFixed(2)}
              </span>
            </div>
          )}
        </div>

        <div className="ftd-sub-box">
          <div className="ftd-row ftd-between" style={{ marginBottom: "0.4em", fontSize: "0.9rem" }}>
            <span>Total Panorama Campaign Volume</span>
            <strong className="mono">${poolRevenue.toLocaleString()} USDC</strong>
          </div>
          <div className="ftd-row ftd-between" style={{ marginBottom: "0.4em", fontSize: "0.9rem" }}>
            <span>3.5% FTDF Public Goods Treasury</span>
            <strong className="mono">${ftdfTreasury.toFixed(2)} USDC</strong>
          </div>
          <div className="ftd-row ftd-between" style={{ marginBottom: "0.8em", fontSize: "0.9rem" }}>
            <span>Total Claimed by Publishers</span>
            <strong className="mono" style={{ color: "#166534" }}>${claimedTotal.toFixed(2)} USDC</strong>
          </div>
          <div style={{ fontSize: "0.78rem", color: "var(--ftd-text-light-muted)" }}>
            <strong>Ledger Event Log:</strong>
            {log.map((entry, idx) => (
              <div key={idx} style={{ marginTop: "0.35em" }}>
                • {entry}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export function LearnPages({ topic, onSelectTopic, onOpenOnboard }: LearnProps) {
  return (
    <main className="ftd-section ftd-section-light ftd-portal-panel">
      <div className="ftd-container">
        {/* Topic Sub-Navigation */}
        <div className="ftd-row" style={{ marginBottom: "1.6em", borderBottom: "1px solid var(--ftd-border-light)", paddingBottom: "0.9em" }}>
          {LEARN_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`ftd-btn ftd-btn-sm ${topic === t.id ? "ftd-btn-primary" : "ftd-btn-outline"}`}
              onClick={() => onSelectTopic(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* ==================== 1B. EXAMPLE USER JOURNEY ==================== */}
        {topic === "user-journey" && (
          <UserJourneyWalkthrough
            onOpenOnboard={onOpenOnboard}
          />
        )}

        {/* ==================== 1. HOW IT WORKS (PLAIN ENGLISH) ==================== */}
        {topic === "how-it-works" && (
          <div>
            <span className="ftd-badge">PLAIN-ENGLISH GUIDE • HOW IT WORKS</span>
            <h1 className="ftd-section-title" style={{ marginTop: "0.35em" }}>
              Like Fair-Trade Coffee — But for Digital Data
            </h1>
            <p style={{ fontSize: "1.12rem", maxWidth: 820 }}>
              When you browse a website, fill out a form, rate a video, or discuss news online, Big
              Tech quietly collects those patterns and sells them for billions.{" "}
              <strong>Fair Trade Data Protocol (FTDP)</strong> flips that model: websites prove
              ownership, users choose exactly what they are comfortable sharing, private info stays
              locked away, and buyers pay the community directly.
            </p>

            {/* Everyday Analogy Box */}
            <div className="ftd-sub-box" style={{ margin: "1.4em 0", borderLeft: "4px solid var(--ftd-accent)" }}>
              <h4 style={{ marginBottom: "0.3em" }}>Think of it like a sealed safety deposit box + a co-op bank account</h4>
              <p style={{ marginBottom: 0 }}>
                Imagine filling out a form on your favorite site. Normally, the whole form goes into
                one big corporate bucket. With FTDP, a tiny script in the page header acts like a
                smart mail sorter: your <strong>password or credit card is shredded immediately</strong>{" "}
                before leaving your browser; your <strong>email or name goes into a locked personal vault</strong>{" "}
                that buyers can never open; and only your <strong>anonymous preferences</strong> (like
                &ldquo;interested in open-source AI&rdquo;) go into the community Data Union to earn
                you rewards.
              </p>
            </div>

            <div className="ftd-card-box" style={{ margin: "1.5em 0", background: "#2B4150", borderColor: "#2B4150" }}>
              <h3 style={{ color: "#FFFFFF", marginBottom: "0.75em" }}>
                End-to-End Flow: From Website Click to Contributor Payout
              </h3>
              <ProtocolFlowDiagram dark />
            </div>

            <h2 style={{ fontSize: "1.85em", marginTop: "1.4em", marginBottom: "0.6em" }}>
              What Breaks Today vs. What Changes With FTDP
            </h2>
            <div className="ftd-grid-2">
              <div className="ftd-card-box">
                <span className="ftd-badge" style={{ background: "rgba(185, 28, 28, 0.1)", color: "#991b1b" }}>
                  Today&apos;s Grey-Market Data Brokers
                </span>
                <ul style={{ paddingLeft: "1.2em", marginBottom: 0 }}>
                  <li>Silent scraping and hidden third-party trackers with no clear consent log.</li>
                  <li>Personal details (email, phone, IP) bundled together and resold endlessly.</li>
                  <li>AI labs and advertisers pay middlemen 30%–50% while users and publishers get $0.</li>
                  <li>No way to verify whether a user actually opted in or later revoked permission.</li>
                </ul>
              </div>
              <div className="ftd-card-box">
                <span className="ftd-badge live">Fair Trade Data Protocol (FTDP)</span>
                <ul style={{ paddingLeft: "1.2em", marginBottom: 0 }}>
                  <li>Granular opt-in consent flags committed to a cryptographic Merkle root.</li>
                  <li>Strict PII separation: passwords/CVV dropped at browser; email/name encrypted in a private vault.</li>
                  <li>Buyers pay directly into a Solana Data Union — 96.5% goes to contributors &amp; publishers.</li>
                  <li>Tiny zero-PII math proofs are timestamped on Solana and saved permanently on Arweave — never raw user data.</li>
                  <li>Time-bounded access grants auto-expire, and anyone can hit the 1-click Solana Force-Revoke Escape Hatch to opt out even if a server goes offline.</li>
                </ul>
              </div>
            </div>

            <div className="ftd-btn-group" style={{ marginTop: "1.8em" }}>
              <button type="button" className="ftd-btn ftd-btn-primary" onClick={onOpenOnboard}>
                Add FTDP to Your Website (3 Steps)
              </button>
              <button type="button" className="ftd-btn ftd-btn-outline" onClick={() => onSelectTopic("data-unions")}>
                Explore Data Unions &amp; Payouts
              </button>
            </div>
          </div>
        )}

        {/* ==================== 2. DATA UNIONS & O(1) SPLITS ==================== */}
        {topic === "data-unions" && (
          <div>
            <span className="ftd-badge solana">SOLANA MAINNET-BETA LIVE • DATA UNIONS</span>
            <h1 className="ftd-section-title" style={{ marginTop: "0.35em" }}>
              Data Unions: A Cooperative for Digital Signals
            </h1>
            <p style={{ fontSize: "1.12rem", maxWidth: 840 }}>
              One person&apos;s browsing data isn&apos;t worth much on its own. Ten thousand people
              pooling anonymized signals together is worth millions to AI labs, researchers, and
              ethical advertisers. A <strong>Data Union</strong> lets communities pool their signals
              and automatically split every dollar earned — fairly, transparently, and in real time.
            </p>

            <div className="ftd-card-box" style={{ margin: "1.4em 0" }}>
              <DataUnionCoopDiagram />
            </div>

            <div className="ftd-grid-2">
              <div className="ftd-card-box">
                <h4>How O(1) Constant-Time Splitting Works (No Math Degree Needed)</h4>
                <p>
                  Normally, paying 50,000 contributors on a blockchain would require looping through
                  50,000 wallets and paying huge fees. FTDP&apos;s{" "}
                  <strong>Constant-Time MultiSplitter</strong> tracks a single running{" "}
                  <em>&ldquo;reward per share&rdquo;</em> odometer using ultra-precise{" "}
                  <code>u128</code> fixed-point math (18 decimal places, zero floating-point drift).
                </p>
                <p style={{ marginBottom: 0 }}>
                  When any contributor clicks <strong>Claim</strong>, the Solana program checks the
                  odometer difference since their last claim and sends their exact share in one tiny,
                  fixed-cost transaction — whether the union has 10 members or 1,000,000.
                </p>
              </div>
              <div className="ftd-card-box">
                <h4>Live Standalone Solana Mainnet-Beta Programs</h4>
                <p style={{ fontSize: "0.9rem" }}>
                  Deployed on Solana Mainnet-Beta under FTDP&apos;s own open-source MIT / Apache-2.0 Anchor codebase:
                </p>
                <div className="ftd-sub-box mono" style={{ fontSize: "0.78rem", wordBreak: "break-all", marginBottom: "0.75em" }}>
                  <strong>Admin MultiSplitter Union (Anchor 0.30.1):</strong>
                  <div>{SOLANA_MAINNET_PROGRAMS.adminUnion.programId}</div>
                  <a href={SOLANA_MAINNET_PROGRAMS.adminUnion.solscanUrl} target="_blank" rel="noopener noreferrer" style={{ color: "var(--ftd-accent)" }}>
                    Inspect on Solscan Mainnet →
                  </a>
                </div>
                <div className="ftd-sub-box mono" style={{ fontSize: "0.78rem", wordBreak: "break-all" }}>
                  <strong>Solana USDC Transfer-Hook Union (Anchor 0.32.1 + IDL):</strong>
                  <div>{SOLANA_MAINNET_PROGRAMS.splUnion.programId}</div>
                  <a href={SOLANA_MAINNET_PROGRAMS.splUnion.solscanUrl} target="_blank" rel="noopener noreferrer" style={{ color: "var(--ftd-accent)" }}>
                    Inspect on Solscan Mainnet →
                  </a>
                </div>
              </div>
            </div>

            <div
              className="ftd-card-box"
              style={{
                margin: "1.5em 0",
                background: "linear-gradient(155deg, #061b29 0%, #0d3247 100%)",
                color: "#ffffff",
                border: "1px solid rgba(104, 199, 189, 0.35)",
              }}
            >
              <span className="ftd-badge solana" style={{ marginBottom: "0.6em" }}>
                NEWS DATA UNION · PUBLISHER SYNDICATION CO-OP
              </span>
              <h3 style={{ color: "#ffffff", marginTop: 0, marginBottom: "0.45em" }}>
                Spotlight: Local Journalism &amp; Independent Publisher Syndication Co-op
              </h3>
              <p style={{ color: "#d6e8f2", fontSize: "0.96rem", lineHeight: 1.6, marginBottom: "1.1em" }}>
                <strong>The Idea:</strong> Hundreds of small local newsrooms, niche blogs, and Top
                News-style aggregators pool audience intent into one unified, buyable network so
                national advertisers can buy across independent media in <strong>one click</strong>{" "}
                instead of defaulting to Meta or Google.
              </p>

              <div className="ftd-grid-3" style={{ marginBottom: "1em" }}>
                <div style={{ background: "rgba(255,255,255,0.06)", border: "1px solid rgba(104,199,189,0.24)", borderRadius: 10, padding: "14px 16px" }}>
                  <h4 style={{ color: "#8ee0d6", fontSize: "0.94rem", margin: "0 0 6px" }}>
                    1. Federated DefraDB Replicas
                  </h4>
                  <p style={{ color: "#c2dbe8", fontSize: "0.84rem", lineHeight: 1.5, margin: 0 }}>
                    Independent publishers run lightweight <code>defradb.rs</code> replicas syncing
                    strictly zero-PII topic streams peer-to-peer — never sharing reader identities
                    or private vaults.
                  </p>
                </div>
                <div style={{ background: "rgba(255,255,255,0.06)", border: "1px solid rgba(104,199,189,0.24)", borderRadius: 10, padding: "14px 16px" }}>
                  <h4 style={{ color: "#fde68a", fontSize: "0.94rem", margin: "0 0 6px" }}>
                    2. RISC Zero Daily Proofs (3:00 AM ET)
                  </h4>
                  <p style={{ color: "#c2dbe8", fontSize: "0.84rem", lineHeight: 1.5, margin: 0 }}>
                    Every morning at 3:00 AM Eastern Time, RISC Zero mathematically proves each
                    participating newsroom&apos;s exact proportional contribution with{" "}
                    <code>piiFields == 0</code>.
                  </p>
                </div>
                <div style={{ background: "rgba(255,255,255,0.06)", border: "1px solid rgba(104,199,189,0.24)", borderRadius: 10, padding: "14px 16px" }}>
                  <h4 style={{ color: "#86efac", fontSize: "0.94rem", margin: "0 0 6px" }}>
                    3. Dynamic Solana MultiSplitter
                  </h4>
                  <p style={{ color: "#c2dbe8", fontSize: "0.84rem", lineHeight: 1.5, margin: 0 }}>
                    Automatically rebalances every publisher&apos;s share weight and settles USDC
                    payouts directly — eliminating the 40–60% ad-tech middleman cut.
                  </p>
                </div>
              </div>

              <div
                style={{
                  padding: "10px 14px",
                  borderRadius: 9,
                  background: "rgba(22, 163, 74, 0.14)",
                  border: "1px solid rgba(134, 239, 172, 0.35)",
                  fontSize: "0.86rem",
                  color: "#e6f9ed",
                }}
              >
                <strong>Fair Trade Journalism:</strong> Keeps local and independent journalism
                financially viable without invasive third-party tracking pixels.
              </div>
            </div>

            <MultiSplitterSimulator />
          </div>
        )}

        {/* ==================== 3. PRIVACY & SOURCE NETWORK DEFRADB ==================== */}
        {topic === "privacy-defradb" && (
          <div>
            <span className="ftd-badge live">LIVE ON RAILWAY • SOURCE NETWORK DEFRADB.RS</span>
            <h1 className="ftd-section-title" style={{ marginTop: "0.35em" }}>
              Privacy by Architecture — Not by Pinky Promise
            </h1>
            <p style={{ fontSize: "1.12rem", maxWidth: 840 }}>
              Most platforms ask you to trust their privacy policy. FTDP enforces privacy at{" "}
              <strong>four independent technical walls</strong>: inside the browser snippet, inside
              per-website encrypted local vaults (with optional &ldquo;only-you-hold-the-key&rdquo;
              wrapping), across federated zero-PII <strong>defradb.rs</strong> replicas, and via
              public zero-PII math receipts on Solana &amp; Arweave with a Solana Force-Revoke Escape
              Hatch.
            </p>

            <div className="ftd-grid-2" style={{ margin: "1.5em 0" }}>
              <div className="ftd-card-box">
                <span className="ftd-badge live" style={{ marginBottom: "0.6em" }}>
                  What FTDP Proves &amp; Pools (Anonymized Only)
                </span>
                <ul style={{ paddingLeft: "1.2em", marginBottom: 0 }}>
                  <li><strong>Consent Bitmask</strong>: exact permissions you toggled on (Analytics, Data Union, AI Training, Ads, Karma).</li>
                  <li><strong>Hashed Pseudonym (<code>uidHash</code>)</strong>: one-way SHA-256 hash — cannot be reversed into your email or name.</li>
                  <li><strong>Non-PII Behavioral Signals</strong>: page path, UTM tags, topic selections, ratings, scroll depth, and allowlisted theme/locale cookies.</li>
                  <li><strong>Public Zero-PII Math Receipts (Solana + Arweave)</strong>: daily at 3:00 AM ET, proportional contributor shares and a proof showing <code>piiFields: 0</code> are snapshotted, proven with RISC Zero, timestamped on Solana, and archived permanently on Arweave — zero raw browsing data ever goes on-chain.</li>
                  <li><strong>Compliance Proof-as-a-Service &amp; Smart Contact Lists (<code>v1.8.0</code>)</strong>: auto-region (<code>AUTO</code>) opt-in receipts with <code>2026-04-v1</code> legal wording hashes, <code>/.well-known/ftdp-consent.json</code> manifests, WordPress &amp; Shopify plugins, and 196B Groth16 exclusion proofs feed HubSpot, Klaviyo, Mailchimp, Zapier, and CSV lists that auto-exclude revoked users.</li>
                </ul>
              </div>
              <div className="ftd-card-box">
                <span className="ftd-badge" style={{ background: "rgba(185, 28, 28, 0.1)", color: "#991b1b", marginBottom: "0.6em" }}>
                  Hard-Blocked or Isolated (Never Exposed to Buyers)
                </span>
                <ul style={{ paddingLeft: "1.2em", marginBottom: 0 }}>
                  <li><strong>Passwords, PINs, CVV, Card Numbers, SSNs, File Uploads</strong>: hard-dropped inside the browser before any network request is made.</li>
                  <li><strong>Auth / Session / JWT / CSRF Cookies</strong>: automatically stripped by regex blocklist — never captured.</li>
                  <li><strong>Email, Name, Phone, Street Address</strong>: auto-routed into <code>FtdpPiiVault</code> (AES-256-GCM local-only, or optional <code>v1-client:</code> user-only key so not even the server operator can unlock it) and hard-blocked from federated peer replication.</li>
                  <li><strong>Compliance Contacts &amp; GDPR Art. 17 Tombstones</strong>: optional opt-in contacts live in owner-only AES-256-GCM <code>compliance-contact</code> envelopes (never in public Merkle trees); zero-email <code>FTDP.recordRevocation()</code> permanently erases the envelope and leaves only an irreversible zero-PII tombstone.</li>
                  <li><strong>Spoofed Websites &amp; Ignored Opt-Outs</strong>: unverified origins are blocked with <code>HTTP 403</code>, and anyone can post a signed Force-Revoke Escape Hatch note directly on Solana to withdraw consent permissionlessly.</li>
                </ul>
              </div>
            </div>

            <div className="ftd-sub-box">
              <h4>Why Source Network <code>defradb.rs</code> + Federated Replicas?</h4>
              <p style={{ marginBottom: 0 }}>
                FTDP runs on Source Network&apos;s pure-Rust <strong>defradb.rs v0.20.0</strong>{" "}
                (dual-licensed Apache-2.0 / MIT — avoiding restrictive BSL licenses). Community
                operators can launch a federated read/verify replica in one command
                (<code>docker compose --profile federated-replica up -d</code>) that syncs strictly
                zero-PII Data Union collections (<code>FtdpAnonRecord</code>) over libp2p —{" "}
                <strong>never</strong> replicating private <code>FtdpPiiVault</code> vaults.
              </p>
            </div>
          </div>
        )}

        {/* ==================== 4. ECOSYSTEM & 8 LIVE VERIFIED SITES ==================== */}
        {topic === "ecosystem" && (
          <div>
            <span className="ftd-badge live">OPEN ECOSYSTEM • 8 LIVE VERIFIED WEBSITES</span>
            <h1 className="ftd-section-title" style={{ marginTop: "0.35em" }}>
              Live Websites &amp; Marketplaces Built on Fair Trade Data
            </h1>
            <p style={{ fontSize: "1.08rem", maxWidth: 840 }}>
              FTDP is an open base layer anyone can plug into. Apps keep their own brand, UI, and
              proprietary business logic while connecting to shared zero-PII Data Unions and
              portable reputation through the public <code>@ftdp/sdk</code>.
            </p>

            {/* Featured Core Platforms (2-card highlight row) */}
            <div className="ftd-grid-2" style={{ marginTop: "1.5em", gap: "1.25em" }}>
              <div className="ftd-card-box" style={{ padding: 0, overflow: "hidden", display: "flex", flexDirection: "column" }}>
                <div style={{ position: "relative", height: 148, overflow: "hidden", background: "#061522" }}>
                  <img
                    src="/images/unions/panorama-cover.jpg"
                    alt=""
                    aria-hidden="true"
                    style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                  />
                  <div
                    aria-hidden="true"
                    style={{
                      position: "absolute",
                      inset: 0,
                      background: "linear-gradient(180deg, rgba(6,21,34,0.22) 0%, rgba(6,21,34,0.72) 100%)",
                    }}
                  />
                  <div
                    style={{
                      position: "absolute",
                      bottom: 12,
                      left: 16,
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 9,
                      background: "rgba(6,18,30,0.68)",
                      backdropFilter: "blur(8px)",
                      border: "1px solid rgba(255,255,255,0.2)",
                      borderRadius: 10,
                      padding: "6px 12px 6px 8px",
                    }}
                  >
                    <PanoramaMark size={26} alt="Panorama Protocol logo" />
                    <span style={{ fontFamily: "var(--v2-mono)", fontSize: "0.74rem", fontWeight: 700, letterSpacing: "0.08em", color: "#ffffff" }}>
                      PANORAMAPROTOCOL.COM
                    </span>
                  </div>
                </div>
                <div style={{ padding: "1.15em 1.25em 1.25em", display: "flex", flexDirection: "column", gap: "0.45em", flex: 1 }}>
                  <span className="ftd-badge live" style={{ alignSelf: "flex-start" }}>Ethical Ad Network &amp; Click Bounties</span>
                  <h4 style={{ margin: "0.15em 0 0", display: "flex", alignItems: "center", gap: 8 }}>
                    <PanoramaMark size={20} alt="" />
                    Panorama Protocol
                  </h4>
                  <p style={{ fontSize: "0.9rem", color: "var(--ftd-text-light-muted)", margin: 0, lineHeight: 1.52 }}>
                    Privacy-safe behavioral ad network and AI agent demand layer. Advertisers settle
                    in USDC over <code>x402</code> &amp; <code>/mcp</code> and route 96.5% straight
                    back to verified publishers with zero personal tracking.
                  </p>
                  <div style={{ marginTop: "auto", paddingTop: "0.5em", display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <span style={{ fontSize: "0.76rem", fontFamily: "var(--v2-mono)", color: "#156d65", fontWeight: 600 }}>
                      4 Data Unions
                    </span>
                    <a href="https://panoramaprotocol.com" target="_blank" rel="noopener noreferrer" style={{ fontSize: "0.84rem", fontWeight: 700, color: "var(--v2-navy)" }}>
                      Visit panoramaprotocol.com ↗
                    </a>
                  </div>
                </div>
              </div>

              <div className="ftd-card-box" style={{ padding: 0, overflow: "hidden", display: "flex", flexDirection: "column" }}>
                <div style={{ position: "relative", height: 148, overflow: "hidden", background: "#071825" }}>
                  <img
                    src="/images/unions/news-crypto-cover.jpg"
                    alt=""
                    aria-hidden="true"
                    style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                  />
                  <div
                    aria-hidden="true"
                    style={{
                      position: "absolute",
                      inset: 0,
                      background: "linear-gradient(180deg, rgba(6,21,34,0.22) 0%, rgba(6,21,34,0.72) 100%)",
                    }}
                  />
                  <div
                    style={{
                      position: "absolute",
                      bottom: 12,
                      left: 16,
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 9,
                      background: "rgba(6,18,30,0.68)",
                      backdropFilter: "blur(8px)",
                      border: "1px solid rgba(255,255,255,0.2)",
                      borderRadius: 10,
                      padding: "6px 12px 6px 8px",
                    }}
                  >
                    <img src="/images/hero-logo.png" alt="Fair Trade Data logo" width={26} height={26} style={{ width: 26, height: 26, borderRadius: 6, display: "block" }} />
                    <span style={{ fontFamily: "var(--v2-mono)", fontSize: "0.74rem", fontWeight: 700, letterSpacing: "0.08em", color: "#ffffff" }}>
                      FAIRTRADEDATA.ORG
                    </span>
                  </div>
                </div>
                <div style={{ padding: "1.15em 1.25em 1.25em", display: "flex", flexDirection: "column", gap: "0.45em", flex: 1 }}>
                  <span className="ftd-badge live" style={{ alignSelf: "flex-start" }}>Protocol Hub &amp; Compliance Suite</span>
                  <h4 style={{ margin: "0.15em 0 0" }}>Fair Trade Data Protocol</h4>
                  <p style={{ fontSize: "0.9rem", color: "var(--ftd-text-light-muted)", margin: 0, lineHeight: 1.52 }}>
                    Open-source base layer, GDPR/CCPA/TCPA compliance suite (free up to 10k
                    records/yr), Live Data Unions marketplace, and the Living History browser light
                    node extension.
                  </p>
                  <div style={{ marginTop: "auto", paddingTop: "0.5em", display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <span style={{ fontSize: "0.76rem", fontFamily: "var(--v2-mono)", color: "#156d65", fontWeight: 600 }}>
                      3 Data Unions
                    </span>
                    <a href="https://fairtradedata.org" target="_blank" rel="noopener noreferrer" style={{ fontSize: "0.84rem", fontWeight: 700, color: "var(--v2-navy)" }}>
                      Visit fairtradedata.org ↗
                    </a>
                  </div>
                </div>
              </div>
            </div>

            {/* Remaining 6 Live Verified Websites */}
            <h2 style={{ fontSize: "1.4em", color: "var(--ftd-heading-light)", margin: "1.6em 0 0.7em" }}>
              All 8 Live Verified Ecosystem Websites
            </h2>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(250px, 1fr))",
                gap: "1.1em",
              }}
            >
              {[
                {
                  name: "Fair Trade Data",
                  domain: "fairtradedata.org",
                  url: "https://fairtradedata.org",
                  badge: "Core Protocol",
                  cover: "/images/unions/news-crypto-cover.jpg",
                  unions: "Panorama · AI Training · News",
                  desc: "Compliance suite, Living History light node, Data Clean Rooms, and x402/MCP gateway.",
                },
                {
                  name: "Panorama Protocol",
                  domain: "panoramaprotocol.com",
                  url: "https://panoramaprotocol.com",
                  badge: "Ad Network",
                  cover: "/images/unions/panorama-cover.jpg",
                  isPanorama: true,
                  unions: "Panorama · AI · News · E-Commerce",
                  desc: "Zero-tracking behavioral ad network, click bounties, and USDC publisher payouts.",
                },
                {
                  name: "Comment Protocol",
                  domain: "commentprotocol.com",
                  url: "https://commentprotocol.com",
                  badge: "Discussion Layer",
                  cover: "/images/unions/ai-training-cover.jpg",
                  unions: "Panorama · AI Training · Creator",
                  desc: "Reusable discussion threads, star ratings, and portable cross-app user karma.",
                },
                {
                  name: "Top News Network",
                  domain: "topnews.network",
                  url: "https://topnews.network",
                  badge: "News & Media",
                  cover: "/images/market-ttn.png",
                  unions: "Panorama · AI Training · News",
                  desc: "Independent newsroom & crypto pulse aggregator streaming consented reading signals.",
                },
                {
                  name: "Streamy",
                  domain: "streamy.rocks",
                  url: "https://streamy.rocks",
                  badge: "Video Streaming",
                  cover: "/images/market-streamy.webp",
                  unions: "Panorama · AI Training · Creator",
                  desc: "Decentralized video streaming (streamy://<cid>) paired with ethical viewer rewards.",
                },
                {
                  name: "RateMyVideo",
                  domain: "ratemyvideo.xyz",
                  url: "https://ratemyvideo.xyz",
                  badge: "Video Discovery",
                  cover: "/images/unions/ugc-creator-cover.jpg",
                  unions: "Panorama · AI Training · Creator",
                  desc: "Community video ratings, creator discovery, and zero-PII momentum signals.",
                },
                {
                  name: "RateMyMusic",
                  domain: "ratemy.music",
                  url: "https://ratemy.music",
                  badge: "Music Reviews",
                  cover: "/images/unions/ugc-creator-cover.jpg",
                  unions: "Panorama · AI Training · Creator",
                  desc: "Listener ratings, track discussion threads, and aggregate music trend cohorts.",
                },
                {
                  name: "Unstoppable Code",
                  domain: "unstoppablecode.com",
                  url: "https://unstoppablecode.com",
                  badge: "Dev Shop & E-Books",
                  cover: "/images/unions/ecommerce-cover.jpg",
                  unions: "Panorama · AI · News · E-Commerce",
                  desc: "Developer guides, digital e-books, and apparel store feeding zero-PII shopping intent.",
                },
              ].map((site) => (
                <div
                  key={site.domain}
                  className="ftd-card-box"
                  style={{ padding: 0, overflow: "hidden", display: "flex", flexDirection: "column" }}
                >
                  <div style={{ position: "relative", height: 96, overflow: "hidden", background: "#0b1a27" }}>
                    <img
                      src={site.cover}
                      alt=""
                      aria-hidden="true"
                      loading="lazy"
                      style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                    />
                    <div
                      aria-hidden="true"
                      style={{
                        position: "absolute",
                        inset: 0,
                        background: "linear-gradient(180deg, rgba(6,21,34,0.2) 0%, rgba(6,21,34,0.62) 100%)",
                      }}
                    />
                    <span
                      style={{
                        position: "absolute",
                        top: 9,
                        left: 10,
                        fontFamily: "var(--v2-mono)",
                        fontSize: "0.62rem",
                        fontWeight: 700,
                        letterSpacing: "0.06em",
                        textTransform: "uppercase",
                        color: "#ecfeff",
                        background: "rgba(6,23,36,0.66)",
                        border: "1px solid rgba(255,255,255,0.2)",
                        borderRadius: 999,
                        padding: "3px 8px",
                      }}
                    >
                      {site.badge}
                    </span>
                    <span
                      style={{
                        position: "absolute",
                        bottom: 8,
                        right: 10,
                        fontFamily: "var(--v2-mono)",
                        fontSize: "0.62rem",
                        fontWeight: 700,
                        color: "#86efac",
                        background: "rgba(6,23,36,0.7)",
                        borderRadius: 999,
                        padding: "2px 8px",
                      }}
                    >
                      ● Live
                    </span>
                  </div>
                  <div style={{ padding: "0.95em 1.05em 1.05em", display: "flex", flexDirection: "column", gap: "0.35em", flex: 1 }}>
                    <h4 style={{ margin: 0, fontSize: "1.02rem", display: "flex", alignItems: "center", gap: 7 }}>
                      {site.isPanorama && <PanoramaMark size={18} alt="" />}
                      {site.name}
                    </h4>
                    <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.72rem", color: "#156d65", fontWeight: 600 }}>
                      {site.domain}
                    </div>
                    <p style={{ fontSize: "0.84rem", color: "var(--ftd-text-light-muted)", margin: "0.15em 0 0", lineHeight: 1.48 }}>
                      {site.desc}
                    </p>
                    <div style={{ marginTop: "auto", paddingTop: "0.55em", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <span style={{ fontSize: "0.7rem", color: "var(--ftd-text-light-muted)" }}>{site.unions}</span>
                      <a
                        href={site.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{ fontSize: "0.8rem", fontWeight: 700, color: "var(--v2-navy)" }}
                      >
                        Visit ↗
                      </a>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="ftd-btn-group" style={{ marginTop: "1.8em" }}>
              <button type="button" className="ftd-btn ftd-btn-primary" onClick={onOpenOnboard}>
                Onboard Your Website (DNS + Snippet)
              </button>
              <a
                className="ftd-btn ftd-btn-outline"
                href="https://panoramaprotocol.com"
                target="_blank"
                rel="noopener noreferrer"
                style={{ display: "inline-flex", alignItems: "center", gap: 7 }}
              >
                <PanoramaMark size={16} alt="" />
                Explore Panorama Protocol Ads →
              </a>
            </div>
          </div>
        )}

        {/* ==================== 5. HONEST DELIVERY ROADMAP & FUTURE UPGRADES ==================== */}
        {topic === "roadmap" && (
          <div>
            <span className="ftd-badge live">TRANSPARENT DELIVERY TRACKER &amp; UPGRADE ROADMAP</span>
            <h1 className="ftd-section-title" style={{ marginTop: "0.35em" }}>
              Protocol Roadmap &amp; Post-Mainnet Upgrades
            </h1>
            <p style={{ fontSize: "1.1rem", maxWidth: 840 }}>
              An open, verifiable tracker of what is live on Solana Mainnet-Beta &amp; production
              today, upcoming external audit &amp; governance milestones, and the decentralized
              network upgrades planned next.
            </p>

            {/* Visual SVG Roadmap Diagram */}
            <div className="ftd-card-box" style={{ margin: "1.4em 0", background: "#2B4150", borderColor: "#2B4150" }}>
              <div className="ftd-row ftd-between" style={{ marginBottom: "0.8em" }}>
                <strong style={{ color: "#FFFFFF" }}>Live Production Status</strong>
                <span className="mono" style={{ color: "#92BAD3", fontWeight: 600, fontSize: "0.88rem" }}>
                  LIVE ON SOLANA MAINNET-BETA · Phase 2 Upgrades Next
                </span>
              </div>
              <RoadmapTimelineDiagram />
            </div>

            {/* Phase 1: Shipped & Active Launch Milestones */}
            <h2 style={{ fontSize: "1.55em", color: "var(--ftd-heading-light)", margin: "1.4em 0 0.65em" }}>
              Phase 1: Core Protocol, Solana Mainnet-Beta Launch &amp; Hardening
            </h2>
            <div className="ftd-grid-2">
              {[
                {
                  badge: "COMPLETE",
                  live: true,
                  title: "M1: Open-Source Protocol Suite & Automated CI",
                  items: [
                    "MIT / Apache-2.0 monorepo published on GitHub (COMMENTZRUS/fair-trade-data-protocol).",
                    "Automated GitHub Actions CI across Solidity + 60-step fuzz, SDK, Node 106/106, Cross-stack E2E + Examples, Rust LensVM WASM, Solana Anchor check, and Portal build.",
                    "All 9 internal pre-audit review findings (FTDP-H3/H4, M1, L2/L3, and EVM invariants) remediated across EVM and Solana programs (checked u128 RPS with ceiling accounting, pre-funded unallocated parking, program-owner checks, self-signed withdraws). Independent 3rd-party firm audit report is scheduled in M5.",
                  ],
                },
                {
                  badge: "LIVE NOW",
                  live: true,
                  title: "M2: Hardened Node, Source defradb.rs, Account Login & USDC Portal",
                  items: [
                    "Self-hosted Source Network defradb.rs v0.20.0 (Apache-2.0/MIT — zero Source account required) + Zero-RAM SQLite/Postgres/DefraDB outbox & incremental Merkle worker live on Railway with persistent volumes (/data/defradb & /data).",
                    "One-click Email, Google, and Wallet login with automatic embedded Solana & Ethereum USDC payout wallets, native Solana Ed25519 auth, strict multi-origin CORS, DNS TXT & HTML meta domain verification, auto-created Private Data Unions (included free on every tier), and live /sdk/ftdp-snippet.js.",
                    "100% USDC-native portal live on Vercel at fairtradedata.org.",
                  ],
                },
                {
                  badge: "LIVE ON MAINNET-BETA",
                  live: true,
                  title: "M3–M4: Standalone Solana Mainnet-Beta USDC Data Unions",
                  items: [
                    `Mainnet Admin USDC MultiSplitter (Anchor 0.30.1, checked u128 RPS): ${SOLANA_MAINNET_PROGRAMS.adminUnion.programId}`,
                    `Mainnet Solana USDC Transfer-Hook Union (Anchor 0.32.1 + on-chain IDL): ${SOLANA_MAINNET_PROGRAMS.splUnion.programId}`,
                    `Devnet E2E Verified on hardened ${SOLANA_DEVNET_PROGRAMS.adminUnion.programId} (0 retroactive dilution, 0 dust, exact pro-rata payouts).`,
                    `Guarded-beta custody disclosure: Mainnet-Beta program upgrade authority is currently held by a single-signer key (${SOLANA_MAINNET_PROGRAMS.upgradeAuthority}, distinct from deployer ${SOLANA_MAINNET_PROGRAMS.deployer}) pending transfer to FTDF Squads v4 Multisig in M6.`,
                  ],
                },
                {
                  badge: "LIVE NOW",
                  live: true,
                  title: "M4.5: Agentic Data Economy (x402, Remote MCP, Receipts & Kill Switch)",
                  items: [
                    "Machine-readable /.well-known/agent.json, /llms.txt, /openapi.json, HTTP 402 (x402) pay-per-query USDC licensing, and hosted Streamable-HTTP Remote MCP (/mcp) with 13 scoped tools & @ftdp/agent-sdk.",
                    "Cryptographic FTDP_CONSENT_V1 provenance receipts (GET /v1/receipts/:id), 9 open-privacy WASM Compute-to-Data kernels (including zero-PII sentiment analysis), fail-closed Panorama signal bridge (400 pii_forbidden + Sybil caps), and signed HMAC webhooks.",
                    "Autonomous Steward Agents (quant + AES-256-GCM BYO LLM), KYA (0–100) buyer trust scores, A2A Request-for-Data (RFD) deal rooms, daily spend ceilings, and 1-click Emergency Kill Switch in the Site Owner Dashboard.",
                  ],
                },
                {
                  badge: "LIVE NOW",
                  live: true,
                  title: "M4.6: ZK-Validium Decentralization Suite & Living History Light Node",
                  items: [
                    "Permanent $0 Arweave receipts dual-anchored inside Solana Mainnet-Beta Memos (zero raw user data or PII ever uploaded to Arweave or Solana).",
                    "Living History v3.14.0 Chrome/Brave/Firefox (Desktop & Android 142+) extension verifies BLS12-381 Groth16 proofs, permanent Arweave epoch receipts (<= 100 KB), and multi-replica federated watchtower cross-checks fail-closed right in your browser against pinned VK, imageId, and anchor signer(s).",
                    "Permissionless Solana L1 Force-Revoke Escape Hatch, 1-command read-only federated zero-PII DefraDB replicas (FtdpPiiVault never synced), and optional client-wrapped v1-client: PII vaults.",
                  ],
                },
                {
                  badge: "LIVE NOW",
                  live: true,
                  title: "M4.7–M4.8: Post-SSL Compliance Backbone, Regional Legal Text & Quiet OfferBox",
                  items: [
                    "ftdp-snippet.js v1.8.0, WordPress/WooCommerce plugin, Shopify App Proxy, and 6 standalone CRM/ESP connector ZIPs (HubSpot, Klaviyo, Mailchimp, SendGrid, Twilio, Zapier) auto-detect region (AUTO: GDPR, CCPA, TCPA, EU AI Act, Global), snapshot versioned 2026-04-v1 legal wording + hashes, and serve /.well-known/ftdp-consent.json manifests.",
                    "Post-SSL outbound headers (X-FTDP-Consent-Proof, X-FTDP-Receipt, X-FTDP-Manifest), paginated GA4 backfill (up to 25k rows), Chain-of-Custody Deletion Certificates, and isolated per-compliance-epoch Arweave Turbo + Solana Memo anchors replicating across federated DefraDB peers.",
                    "Living History adds the ambient Verified Permission padlock, dedicated Revocation Center & Opt-In Consent lookup (hashed locally), and a bottom-right Gift Box icon for the Quiet OfferBox alongside BYOC AI memory vaults.",
                  ],
                },
                {
                  badge: "LIVE NOW",
                  live: true,
                  title: "M4.9: Zero-PII Web3 Retargeting, Attention Tiers & Relative Region Cohorts (v3.13.0)",
                  items: [
                    "Ed25519-signed Offer Catalog matched 100% locally in Quiet OfferBox, weekly k ≥ 20 cohort passes, unlinkable HMAC frequency caps & attribution nullifiers, and 1-click Blind Follow / Already Bought suppression.",
                    "Panorama & Data Union retargeting suite: Lookalike Cohort Seed Exchange, Cross-Merchant Warm Category Abandonment Pools (zero SKUs), First-Party Context-Slot Auctions (window.FTDP.getContextSlot), and Verified Human Attention Tiers (1.85× / 1.35× / 1.0× / 0.5×).",
                    "Zero-IP country & state/timezone auto-bucketing (US-ET, US-PT, CA-ON, GB) with ?region= filtering and k ≥ 20 auto-rollup (subregion → parent country → GLOBAL) across x402, free samples, cohorts, and Quiet OfferBox.",
                  ],
                },
                {
                  badge: "NEXT MILESTONES",
                  live: false,
                  title: "M5–M6: Live MPC Ceremony, 3rd-Party Audit, Squads v4 Handover & npm Publish",
                  items: [
                    "Live 3+ Party Groth16 MPC Ceremony (M5): Execute the public BLS12-381 trusted-setup ceremony (node/scripts/groth16-mpc-ceremony.mjs, docs/GROTH16-CEREMONY.md), publish the verified transcript hash, and pin the ceremony VK across node and extension verifiers.",
                    "Independent Third-Party Security Audit (M5): Commission and publish a public external firm audit report covering Solana programs & privacy firewall (docs/SECURITY-AUDIT-BRIEF.md) prior to large-scale TVL.",
                    "Squads v4 Multisig Handover (M6): Transition program upgrade authority from current single-signer guarded beta to FTDF Squads v4 Multisig.",
                    "Publish @ftdp/sdk@1.0.0 to npm registry via automated .github/workflows/publish-sdk.yml alongside the hosted CDN snippet.",
                  ],
                },
              ].map((m) => (
                <div key={m.title} className="ftd-card-box">
                  <span className={`ftd-badge ${m.live ? "live" : ""}`} style={{ marginBottom: "0.5em" }}>
                    {m.badge}
                  </span>
                  <h4 style={{ marginBottom: "0.5em" }}>{m.title}</h4>
                  <ul style={{ paddingLeft: "1.15em", marginBottom: 0, fontSize: "0.9rem" }}>
                    {m.items.map((it) => (
                      <li key={it} style={{ marginBottom: "0.35em", wordBreak: "break-word" }}>
                        {it}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>

            {/* Live Proof Links Strip */}
            <div className="ftd-sub-box" style={{ marginTop: "1.2em", display: "flex", flexWrap: "wrap", gap: "0.7em", alignItems: "center", justifyContent: "space-between" }}>
              <div>
                <strong style={{ color: "var(--ftd-heading-light)" }}>Verify Live On-Chain Solana Mainnet-Beta Programs &amp; E2E Proofs</strong>
                <div style={{ fontSize: "0.86rem", color: "var(--ftd-text-light-muted)" }}>
                  Inspect both live Solana Mainnet-Beta programs and our verified multi-stream Devnet E2E payout proof on Solscan.
                </div>
              </div>
              <div className="ftd-row">
                <a
                  className="ftd-btn ftd-btn-primary ftd-btn-sm"
                  href={SOLANA_MAINNET_PROGRAMS.adminUnion.solscanUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Mainnet Admin Union
                </a>
                <a
                  className="ftd-btn ftd-btn-primary ftd-btn-sm"
                  href={SOLANA_MAINNET_PROGRAMS.splUnion.solscanUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Mainnet Transfer-Hook USDC Union
                </a>
                <a
                  className="ftd-btn ftd-btn-primary ftd-btn-sm"
                  href={LIVE_ZK_VALIDIUM_PROOFS.arweaveReceiptUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Live Arweave Receipt ↗
                </a>
                <a
                  className="ftd-btn ftd-btn-outline ftd-btn-sm"
                  href={LIVE_ZK_VALIDIUM_PROOFS.solanaDualAnchorUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Solana Dual-Anchor Memo ↗
                </a>
                <a
                  className="ftd-btn ftd-btn-outline ftd-btn-sm"
                  href={DEVNET_E2E_PAYOUT_TX_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Verified Devnet USDC E2E Payout Tx
                </a>
              </div>
            </div>

            {/* Phase 2: Post-Mainnet Protocol Upgrades */}
            <h2 style={{ fontSize: "1.55em", color: "var(--ftd-heading-light)", margin: "1.8em 0 0.45em" }}>
              Phase 2: Post-Mainnet Decentralized Network Upgrades
            </h2>
            <p style={{ fontSize: "0.98rem", color: "var(--ftd-text-light-muted)", maxWidth: 840, marginBottom: "1.1em" }}>
              FTDP launches on Mainnet-Beta with a sovereign, self-hosted Source Network{" "}
              <code>defradb.rs</code> node (requiring zero third-party SaaS accounts). Phase 2
              progressively removes every remaining single-operator dependency — moving proving to{" "}
              <strong>Boundless</strong>, custody to threshold multisigs, storage to federated P2P
              peers, compute to staked WASM workers, and hosting to IPFS/ENS:
            </p>

            <div className="ftd-grid-2">
              {[
                {
                  tag: "UPGRADE 1 · STORAGE & P2P (PROFILE LIVE)",
                  title: "Multi-Node Self-Hosted defradb.rs P2P Mesh & Watchtowers",
                  desc: "The 1-command federated-replica Docker profile and browser watchtower cross-checks are live for community operators (FTDP_DEFRADB_PEERS). Anonymized datasets (FtdpAnonRecord, CommentRecord, RatingRecord, VoteRecord) replicate across independent peers while FtdpPiiVault stays strictly local-only and hard-blocked from P2P sync.",
                },
                {
                  tag: "UPGRADE 2 · DECENTRALIZED ZK PROVING (PLANNED)",
                  title: "Boundless (RISC Zero) Permissionless Proving Marketplace",
                  desc: "Move nightly 3:00 AM ET and per-epoch zkVM proving off single-host workers onto Boundless, RISC Zero's decentralized proving marketplace. Independent GPU provers compete in open auctions to generate verifiable STARK-to-Groth16 epoch proofs checked against pinned imageId & VK on-chain and in browser light nodes — removing single-operator prover trust and throughput limits, with optional multi-prover verification later.",
                },
                {
                  tag: "UPGRADE 3 · TRUSTLESS SETTLEMENT (PROOFS LIVE)",
                  title: "Permissionless Relay & On-Chain ZK-Gated MultiSplitter",
                  desc: "BLS12-381 Groth16 + permanent Arweave/Solana ZK-Validium receipts are live today, and RiscZeroUnionSettlement is verified in EVM tests. Next: replace single-signer epoch anchoring with threshold/MPC signing and ship Solana ZK-gated settlement adapters so any permissionless relayer can submit valid proofs to update Data Union share weights without admin keys.",
                },
                {
                  tag: "UPGRADE 4 · DECENTRALIZED KMS & ACP",
                  title: "Optional SourceHub L1 & Orbis Threshold KMS",
                  desc: "Gradual, opt-in upgrade path from single-operator KMS + local Zanzibar ACP to Source Network's validator-backed SourceHub L1 for on-chain ACP anchoring and Orbis decentralized threshold key management — eliminating single-operator key custody without breaking existing apps or requiring token lock-in.",
                },
                {
                  tag: "UPGRADE 5 · DECENTRALIZED COMPUTE-TO-DATA",
                  title: "Staked Wasmtime / Extism Compute Network & Open WASM Algos",
                  desc: "Expand from FTDP's single-node V8 WASM isolate (9 verified built-in kernels live today) to a permissionless pool of staked Wasmtime/Extism worker nodes executing community-submitted DP, MMM, and PSI algorithms — with verifiable execution receipts, automatic USDC escrow settlement, and zero raw record exposure.",
                },
                {
                  tag: "UPGRADE 6 · SCHEMA EVOLUTION",
                  title: "LensVM Zero-Downtime WASM Schema Migrations",
                  desc: "Deploy FTDP's 20 KB Rust LensVM WebAssembly transforms (1.0.0 ↔ 1.1.0 ↔ 2.0.0) directly inside live defradb.rs peers so publishers, unions, and AI buyers can evolve schemas on the fly without re-indexing historical datasets or halting ingestion.",
                },
                {
                  tag: "UPGRADE 7 · CENSORSHIP-RESISTANT INFRA",
                  title: "IPFS / ENS Portal Hosting, Multi-RPC Quorum & Open Gateways",
                  desc: "Publish reproducible builds of fairtradedata.org and ftdp-snippet.js to IPFS/Arweave with ENS/IPNS content addressing, expand multi-provider Solana/EVM RPC quorum (building on the extension's dual-RPC cross-check), and support community-run API gateways so no single PaaS host (Railway or Vercel) can halt access.",
                },
                {
                  tag: "UPGRADE 8 · FOUNDATION GOVERNANCE",
                  title: "Squads v4 Multisig → Timelocked FTDF Decentralized Governance",
                  desc: "Progressive handover from guarded-beta single-signer custody to FTDF Squads v4 Multisig with public on-chain timelocks, transparent 3.5% public-goods treasury accounting, open grants for independent Data Union & prover builders, and community-governed protocol parameters & circuit upgrades.",
                },
              ].map((u) => (
                <div key={u.title} className="ftd-card-box">
                  <span className="ftd-badge" style={{ marginBottom: "0.5em" }}>{u.tag}</span>
                  <h4 style={{ marginBottom: "0.45em" }}>{u.title}</h4>
                  <p style={{ fontSize: "0.9rem", color: "var(--ftd-text-light-muted)", marginBottom: 0 }}>
                    {u.desc}
                  </p>
                </div>
              ))}
            </div>

            <div className="ftd-btn-group" style={{ marginTop: "1.8em" }}>
              <button type="button" className="ftd-btn ftd-btn-primary" onClick={onOpenOnboard}>
                Onboard Your Website &amp; Live API
              </button>
              <a
                className="ftd-btn ftd-btn-outline"
                href="https://panoramaprotocol.com"
                target="_blank"
                rel="noopener noreferrer"
              >
                Explore Panorama Protocol Ads →
              </a>
            </div>
          </div>
        )}

        {/* ==================== 6. LIGHT NODE PROGRAM (VISUAL EXPLAINER) ==================== */}
        {topic === "light-nodes" && (
          <LightNodeProgramPage
            onOpenOnboard={onOpenOnboard}
            onSelectRoadmap={() => onSelectTopic("roadmap")}
          />
        )}
      </div>
    </main>
  );
}
