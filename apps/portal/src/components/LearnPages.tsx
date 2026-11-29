import React, { useState } from "react";
import {
  DataUnionCoopDiagram,
  ProtocolFlowDiagram,
  RoadmapTimelineDiagram,
  UserJourneyDiagram,
} from "./Graphics";
import { SOLANA_DEVNET_PROGRAMS, SOLANA_MAINNET_PROGRAMS } from "../demoData";

export type LearnTopic =
  | "how-it-works"
  | "user-journey"
  | "data-unions"
  | "privacy-defradb"
  | "ecosystem"
  | "roadmap";

interface LearnProps {
  topic: LearnTopic;
  onSelectTopic: (t: LearnTopic) => void;
  onOpenDevelopers: () => void;
  onOpenOptIn: () => void;
}

const LEARN_TABS: Array<{ id: LearnTopic; label: string }> = [
  { id: "how-it-works", label: "How It Works" },
  { id: "user-journey", label: "User Journey" },
  { id: "data-unions", label: "Data Unions & Splits" },
  { id: "privacy-defradb", label: "Privacy & Source DefraDB" },
  { id: "ecosystem", label: "Ecosystem & Comment Protocol" },
  { id: "roadmap", label: "Roadmap & Upgrades" },
];

const JOURNEY_STEPS = [
  {
    step: 1,
    short: "1. Clear Consent",
    badge: "STEP 1 · NO DARK PATTERNS",
    title: "Maya Visits PixelGuild.gg & Chooses What to Share",
    mayaSees:
      "Instead of a sneaky 40-page cookie wall, Maya sees a clean Fair Trade Data toggle: 'Join the Gaming AI Coaching Data Union & split licensing revenue?' She connects her Phantom wallet (or uses an anonymous session) and opts into Gaming AI Coaching + Community Karma — leaving Ad Tracking OFF.",
    underTheHood:
      "PixelGuild.gg verified its domain via DNS TXT (_ftdp-verify.pixelguild.gg) and runs FTDP's 1-tag <head> snippet. Maya's choices set her exact consent bitmask (0b10100) and sign a one-time Solana Ed25519 challenge via POST /api/v1/auth/solana/verify.",
    ledger: {
      piiStatus: "Not submitted yet",
      consentMask: "0b10100 (AI Coaching + Karma ON; Ads OFF)",
      unionShares: "0 shares",
      claimable: "$0.00 (0 SOL)",
      privacyGuarantee: "Zero hidden third-party tracking pixels loaded.",
    },
  },
  {
    step: 2,
    short: "2. Privacy Firewall",
    badge: "STEP 2 · BROWSER + SOURCE DEFRADB.RS",
    title: "Maya Posts a Match Review & Signs Up — Zero PII Leaks",
    mayaSees:
      "Maya creates an account with her email + password, enters a card for tournament merch, and posts a 5-star match breakdown. She doesn't have to configure anything technical — the privacy protection runs automatically.",
    underTheHood:
      "Inside Maya's browser, ftdp-snippet.js hard-drops her password, CVV, and auth cookies before any packet leaves her device. On ftdp-node + Source Network defradb.rs, her email is AES-256-GCM encrypted into PixelGuild's local-only FtdpPiiVault (never replicated). Only her anonymized match stats & rating enter FtdpAnonRecord + CommentRecord with a fresh Merkle Consent Proof.",
    ledger: {
      piiStatus: "Password/CVV DROPPED · Email AES-256-GCM local-only",
      consentMask: "0b10100 (Anchored in Merkle Root)",
      unionShares: "120 shares accrued",
      claimable: "$0.00 (awaiting buyer license)",
      privacyGuarantee: "Buyers physically cannot read FtdpPiiVault — only anonymized signals exist in the pool.",
    },
  },
  {
    step: 3,
    short: "3. Cross-App Union",
    badge: "STEP 3 · PORTABLE KARMA & METERING",
    title: "Maya's Weekly Contributions Earn Data Union Shares Automatically",
    mayaSees:
      "Later that week, Maya rates two esports coaching videos on Streamy and upvotes tactical guides on TTN discussion boards. Her portable Web3 Karma follows her seamlessly, and her contributor dashboard shows her growing Data Union share weight.",
    underTheHood:
      "Every participating app anchors posts to universal targetUris (streamy://, news://) under Comment Protocol v1. FTDP's background metering worker runs POST /api/v1/unions/:id/meter, tallying consented anonymized records into deterministic contributor share updates on the Solana Data Union.",
    ledger: {
      piiStatus: "Still 100% isolated per website",
      consentMask: "0b10100 (Verified across 3 apps)",
      unionShares: "600 shares (6% of active Gaming Union)",
      claimable: "$0.00 (ready for revenue stream)",
      privacyGuarantee: "No cross-site ad profile — only pseudonymous uidHash & verifiable Karma.",
    },
  },
  {
    step: 4,
    short: "4. Ethical AI Query",
    badge: "STEP 4 · COMPUTE-TO-DATA & LICENSING",
    title: "CoachAI Licenses the Pooled Dataset Without Seeing Maya's Identity",
    mayaSees:
      "An AI coaching startup (CoachAI) wants clean, legally consented gameplay analytics — not scraped spam. CoachAI pays $10,000 USDC (or equivalent SOL) directly into the Gaming Data Union smart contract to run a Compute-to-Data training job.",
    underTheHood:
      "FTDP verifies CoachAI's time-bounded access grant and checks every included record against the live Opt-In Merkle Root. CoachAI submits POST /v1/compute/jobs, receiving privacy-safe aggregate outputs with zero raw PII rows exported, while the $10,000 payment lands on-chain in the Solana MultiSplitter PDA.",
    ledger: {
      piiStatus: "Zero raw PII exposed to CoachAI",
      consentMask: "Merkle Proof Verified (canRead = true)",
      unionShares: "600 shares locked at pre-deposit RPS",
      claimable: "$570.00 USDC (Maya's 6% of $9,500 contributor pool)",
      privacyGuarantee: "95% ($9,500) goes to contributors & publishers; 5% ($500) funds FTDF public goods.",
    },
  },
  {
    step: 5,
    short: "5. O(1) Solana Payout",
    badge: "STEP 5 · ZERO DILUTION, < $0.001 FEE",
    title: "Maya Claims Her Exact Share in One Constant-Time Transaction",
    mayaSees:
      "Even though 5,000 new players join the Gaming Data Union the next morning, Maya's $570.00 from CoachAI's license is untouched. She taps 'Claim Rewards' and receives her payout directly in her Phantom wallet in under 1 second.",
    underTheHood:
      "FTDP's Solana MultiSplitter (checked u128 fixed-point RPS scaled by 1e18, live on Devnet) computes Maya's allotment in O(1) constant compute — zero loops over thousands of members, zero retroactive dilution for late joiners, and zero dust left behind.",
    ledger: {
      piiStatus: "Still 100% private & local-only",
      consentMask: "0b10100 (Active for future licenses)",
      unionShares: "600 shares (continuing to accrue)",
      claimable: "$0.00 ($570.00 claimed straight to wallet ✓)",
      privacyGuarantee: "Verified on-chain — zero middleman brokers or opaque platform cuts.",
    },
  },
  {
    step: 6,
    short: "6. Revoke Anytime",
    badge: "STEP 6 · TRUE DATA SOVEREIGNTY",
    title: "Maya Changes Her Mind Later — One Click Stops All Future Sharing",
    mayaSees:
      "Next month, Maya decides she wants a break from AI training. She flips the 'AI Coaching' switch OFF. Future buyers can no longer include her records — yet she keeps 100% of her past payouts and her portable community Karma.",
    underTheHood:
      "Toggling consent OFF immediately updates Maya's leaf in the Opt-In Consent Merkle Tree (new bitmask 0b10000). Any future buyer query requiring bit 2 (AI Training) automatically fails AccessPermissions.canRead() for Maya's records, while her already-accrued MultiSplitter earnings remain permanently claimable.",
    ledger: {
      piiStatus: "Zero PII ever left PixelGuild's encrypted vault",
      consentMask: "0b10000 (AI Training REVOKED; Karma stays ON)",
      unionShares: "Past rewards kept 100% · Excluded from future AI pools",
      claimable: "All historical earnings safely withdrawn ✓",
      privacyGuarantee: "Cryptographic revocation — not a polite 'unsubscribe' email.",
    },
  },
];

/** Interactive 6-Step Example User Journey Component */
function UserJourneyWalkthrough({
  onOpenDevelopers,
  onOpenOptIn,
}: {
  onOpenDevelopers: () => void;
  onOpenOptIn: () => void;
}) {
  const [stepIdx, setStepIdx] = useState(0);
  const current = JOURNEY_STEPS[stepIdx];

  return (
    <div>
      <span className="ftd-badge live">EXAMPLE USER JOURNEY · PLAIN ENGLISH</span>
      <h1 className="ftd-section-title" style={{ marginTop: "0.35em" }}>
        A Day in the Life of Fair Trade Data
      </h1>
      <p style={{ fontSize: "1.1rem", maxWidth: 840 }}>
        Follow <strong>Maya</strong> (an everyday gamer &amp; reader),{" "}
        <strong>PixelGuild.gg</strong> (an independent community site), and{" "}
        <strong>CoachAI</strong> (an ethical AI startup) through 6 real steps — from opt-in
        consent to an instant Solana payout.
      </p>

      {/* Interactive SVG Diagram Band */}
      <div
        className="ftd-card-box"
        style={{ margin: "1.4em 0", background: "#2B4150", borderColor: "#2B4150" }}
      >
        <div className="ftd-row ftd-between" style={{ marginBottom: "0.85em" }}>
          <strong style={{ color: "#FFFFFF" }}>
            Click Any Stage Below to Step Through Maya&apos;s Journey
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
              What Maya Sees (Plain English)
            </span>
            <p style={{ fontSize: "0.95rem", marginBottom: 0 }}>{current.mayaSees}</p>
          </div>

          <div className="ftd-sub-box" style={{ background: "#F3EEE3" }}>
            <span className="ftd-badge" style={{ marginBottom: "0.5em" }}>
              What FTDP Does Under the Hood
            </span>
            <p style={{ fontSize: "0.95rem", marginBottom: 0 }}>{current.underTheHood}</p>
          </div>
        </div>

        {/* Live Privacy & Payout State Ledger */}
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
            Maya&apos;s Live Privacy &amp; Payout State at Step {current.step}
          </div>
          <div className="ftd-grid-2" style={{ gap: "0.75em" }}>
            <div>
              <div style={{ fontSize: "0.78rem", color: "rgba(255,255,255,0.7)" }}>Personal Data (PII)</div>
              <div className="mono" style={{ fontSize: "0.84rem", color: "#FFFFFF" }}>
                {current.ledger.piiStatus}
              </div>
            </div>
            <div>
              <div style={{ fontSize: "0.78rem", color: "rgba(255,255,255,0.7)" }}>Consent Bitmask</div>
              <div className="mono" style={{ fontSize: "0.84rem", color: "#92BAD3" }}>
                {current.ledger.consentMask}
              </div>
            </div>
            <div>
              <div style={{ fontSize: "0.78rem", color: "rgba(255,255,255,0.7)" }}>Data Union Shares</div>
              <div className="mono" style={{ fontSize: "0.84rem", color: "#FFFFFF" }}>
                {current.ledger.unionShares}
              </div>
            </div>
            <div>
              <div style={{ fontSize: "0.78rem", color: "rgba(255,255,255,0.7)" }}>Claimable Rewards</div>
              <div className="mono" style={{ fontSize: "0.84rem", color: "#A9E8C4", fontWeight: 600 }}>
                {current.ledger.claimable}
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

      {/* Why All 3 Sides Win */}
      <h2 style={{ fontSize: "1.55em", color: "var(--ftd-heading-light)", margin: "1.6em 0 0.65em" }}>
        Why Every Participant Wins vs. Big Tech Brokers
      </h2>
      <div className="ftd-grid-3">
        <div className="ftd-card-box">
          <span className="ftd-badge live" style={{ marginBottom: "0.5em" }}>
            Everyday User (Maya)
          </span>
          <h4>Zero Creepy Tracking + Real Payouts</h4>
          <p style={{ fontSize: "0.9rem", color: "var(--ftd-text-light-muted)", marginBottom: 0 }}>
            Instead of getting $0 while shadow brokers resell her profile, Maya controls exact
            consent flags, keeps her PII encrypted, and claims verifiable Solana rewards anytime.
          </p>
        </div>

        <div className="ftd-card-box">
          <span className="ftd-badge" style={{ marginBottom: "0.5em" }}>
            Publisher (PixelGuild.gg)
          </span>
          <h4>5-Minute Setup + New Ethical Revenue</h4>
          <p style={{ fontSize: "0.9rem", color: "var(--ftd-text-light-muted)", marginBottom: 0 }}>
            One DNS TXT record and one <code>&lt;script&gt;</code> tag unlock GDPR-friendly consent
            proofs and automatic publisher Data Union shares — no ad-tech bloat required.
          </p>
        </div>

        <div className="ftd-card-box">
          <span className="ftd-badge solana" style={{ marginBottom: "0.5em" }}>
            Ethical Buyer (CoachAI)
          </span>
          <h4>Clean, Compliant, Audit-Ready Data</h4>
          <p style={{ fontSize: "0.9rem", color: "var(--ftd-text-light-muted)", marginBottom: 0 }}>
            Every dataset comes with cryptographic Merkle consent proofs and privacy-safe
            Compute-to-Data access — zero scraped legal liability and zero PII custody risk.
          </p>
        </div>
      </div>

      <div className="ftd-btn-group" style={{ marginTop: "1.8em" }}>
        <button type="button" className="ftd-btn ftd-btn-primary" onClick={onOpenDevelopers}>
          Connect Your Site in 5 Minutes
        </button>
        <button type="button" className="ftd-btn ftd-btn-outline" onClick={onOpenOptIn}>
          Join as an FTD Data Producer
        </button>
        <a
          className="ftd-btn ftd-btn-outline"
          href="https://solscan.io/tx/65SMETZon4gB6aXBHb6BrqKzqAwQ24spaRuEHEdAn2HLHtE6uRSQTaiD5mVayJzRfG47jd3BJGunxTjbzqthsdnN?cluster=devnet"
          target="_blank"
          rel="noreferrer"
        >
          Inspect Live Solana E2E Payout Proof
        </a>
      </div>
    </div>
  );
}

/** Interactive O(1) Constant-Time MultiSplitter Simulator (in layman's terms!) */
function MultiSplitterSimulator() {
  const [poolRevenue, setPoolRevenue] = useState(0);
  const [aliceShares, setAliceShares] = useState(500);
  const [bobShares, setBobShares] = useState(300);
  const [carolJoined, setCarolJoined] = useState(false);
  const [aliceAccrued, setAliceAccrued] = useState(0);
  const [bobAccrued, setBobAccrued] = useState(0);
  const [carolAccrued, setCarolAccrued] = useState(0);
  const [ftdfTreasury, setFtdfTreasury] = useState(0);
  const [claimedTotal, setClaimedTotal] = useState(0);
  const [log, setLog] = useState<string[]>([
    "Pool initialized with Alice (500 shares), Bob (300 shares), and 5% FTDF public-goods treasury.",
  ]);

  function dropPayment(amount: number) {
    const treasuryCut = amount * 0.05;
    const distributable = amount - treasuryCut;
    const totalShares = aliceShares + bobShares + (carolJoined ? 200 : 0);
    if (totalShares <= 0) return;
    const aGain = (distributable * aliceShares) / totalShares;
    const bGain = (distributable * bobShares) / totalShares;
    const cGain = carolJoined ? (distributable * 200) / totalShares : 0;

    setPoolRevenue((v) => v + amount);
    setFtdfTreasury((v) => v + treasuryCut);
    setAliceAccrued((v) => v + aGain);
    setBobAccrued((v) => v + bGain);
    setCarolAccrued((v) => v + cGain);
    setLog((prev) => [
      `Buyer licensed dataset for $${amount.toLocaleString()} USDC -> Alice +$${aGain.toFixed(2)}, Bob +$${bGain.toFixed(2)}${
        carolJoined ? `, Carol +$${cGain.toFixed(2)}` : ""
      }, FTDF +$${treasuryCut.toFixed(2)}.`,
      ...prev.slice(0, 4),
    ]);
  }

  function joinCarol() {
    if (carolJoined) return;
    setCarolJoined(true);
    setLog((prev) => [
      "Carol joined with 200 shares! Zero retroactive dilution: Alice & Bob keep 100% of past revenue; Carol earns on all future licenses.",
      ...prev.slice(0, 4),
    ]);
  }

  function claimAll() {
    const payout = aliceAccrued + bobAccrued + carolAccrued;
    if (payout <= 0) return;
    setClaimedTotal((v) => v + payout);
    setAliceAccrued(0);
    setBobAccrued(0);
    setCarolAccrued(0);
    setLog((prev) => [
      `Claimed $${payout.toFixed(2)} USDC in O(1) constant compute — zero loops over shareholders.`,
      ...prev.slice(0, 4),
    ]);
  }

  return (
    <div className="ftd-card-box" style={{ marginTop: "1.5em" }}>
      <div className="ftd-row ftd-between" style={{ marginBottom: "0.75em" }}>
        <div>
          <span className="ftd-badge solana">Interactive O(1) MultiSplitter Simulator</span>
          <h3 style={{ margin: "0.4em 0 0.2em" }}>Try a Data Union Payout Right Here</h3>
          <p style={{ fontSize: "0.9rem", color: "var(--ftd-text-light-muted)", marginBottom: 0 }}>
            Drop a buyer payment, add a late joiner (Carol), and verify that past contributors are
            never diluted.
          </p>
        </div>
        <div className="ftd-row">
          <button type="button" className="ftd-btn ftd-btn-primary ftd-btn-sm" onClick={() => dropPayment(10000)}>
            + Drop $10,000 License
          </button>
          <button
            type="button"
            className="ftd-btn ftd-btn-outline ftd-btn-sm"
            disabled={carolJoined}
            onClick={joinCarol}
          >
            {carolJoined ? "Carol Joined (200 shares)" : "+ Add Late Joiner (Carol)"}
          </button>
          <button type="button" className="ftd-btn ftd-btn-outline ftd-btn-sm" onClick={claimAll}>
            Claim All Payouts
          </button>
        </div>
      </div>

      <div className="ftd-grid-2" style={{ marginTop: "1em" }}>
        <div className="ftd-sub-box">
          <div className="ftd-row ftd-between" style={{ marginBottom: "0.6em" }}>
            <strong>Alice (Website Contributor)</strong>
            <span className="mono" style={{ color: "var(--ftd-heading-light)", fontWeight: 600 }}>
              Claimable: ${aliceAccrued.toFixed(2)}
            </span>
          </div>
          <label className="ftd-row" style={{ fontSize: "0.85rem" }}>
            <span>Shares: {aliceShares}</span>
            <input
              type="range"
              min={100}
              max={1000}
              step={50}
              value={aliceShares}
              onChange={(e) => setAliceShares(Number(e.target.value))}
              style={{ flex: 1 }}
            />
          </label>

          <div className="ftd-row ftd-between" style={{ margin: "0.9em 0 0.6em" }}>
            <strong>Bob (Mobile Node / Reader)</strong>
            <span className="mono" style={{ color: "var(--ftd-heading-light)", fontWeight: 600 }}>
              Claimable: ${bobAccrued.toFixed(2)}
            </span>
          </div>
          <label className="ftd-row" style={{ fontSize: "0.85rem" }}>
            <span>Shares: {bobShares}</span>
            <input
              type="range"
              min={100}
              max={1000}
              step={50}
              value={bobShares}
              onChange={(e) => setBobShares(Number(e.target.value))}
              style={{ flex: 1 }}
            />
          </label>

          {carolJoined && (
            <div className="ftd-row ftd-between" style={{ marginTop: "0.9em", paddingTop: "0.6em", borderTop: "1px solid var(--ftd-border-light)" }}>
              <strong>Carol (Late Joiner • 200 shares)</strong>
              <span className="mono" style={{ color: "#166534", fontWeight: 600 }}>
                Claimable: ${carolAccrued.toFixed(2)}
              </span>
            </div>
          )}
        </div>

        <div className="ftd-sub-box">
          <div className="ftd-row ftd-between" style={{ marginBottom: "0.4em", fontSize: "0.9rem" }}>
            <span>Total Licensed Volume</span>
            <strong className="mono">${poolRevenue.toLocaleString()} USDC</strong>
          </div>
          <div className="ftd-row ftd-between" style={{ marginBottom: "0.4em", fontSize: "0.9rem" }}>
            <span>5% FTDF Public Goods Treasury</span>
            <strong className="mono">${ftdfTreasury.toFixed(2)} USDC</strong>
          </div>
          <div className="ftd-row ftd-between" style={{ marginBottom: "0.8em", fontSize: "0.9rem" }}>
            <span>Total Claimed by Contributors</span>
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

export function LearnPages({ topic, onSelectTopic, onOpenDevelopers, onOpenOptIn }: LearnProps) {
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
            onOpenDevelopers={onOpenDevelopers}
            onOpenOptIn={onOpenOptIn}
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
                  <li>Buyers pay directly into a Solana Data Union — 95% goes to contributors &amp; publishers.</li>
                  <li>Time-bounded access grants automatically expire and revoke via Source Network Zanzibar ACP.</li>
                </ul>
              </div>
            </div>

            <div className="ftd-btn-group" style={{ marginTop: "1.8em" }}>
              <button type="button" className="ftd-btn ftd-btn-primary" onClick={onOpenDevelopers}>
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
            <span className="ftd-badge solana">SOLANA DEVNET LIVE • DATA UNIONS</span>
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
                  <a href={SOLANA_MAINNET_PROGRAMS.adminUnion.solscanUrl} target="_blank" rel="noreferrer" style={{ color: "var(--ftd-accent)" }}>
                    Inspect on Solscan Mainnet →
                  </a>
                </div>
                <div className="ftd-sub-box mono" style={{ fontSize: "0.78rem", wordBreak: "break-all" }}>
                  <strong>SPL Token-2022 Transfer-Hook Union (Anchor 0.32.1 + IDL):</strong>
                  <div>{SOLANA_MAINNET_PROGRAMS.splUnion.programId}</div>
                  <a href={SOLANA_MAINNET_PROGRAMS.splUnion.solscanUrl} target="_blank" rel="noreferrer" style={{ color: "var(--ftd-accent)" }}>
                    Inspect on Solscan Mainnet →
                  </a>
                </div>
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
              <strong>three independent technical walls</strong>: inside the browser snippet, inside
              the DNS-locked ingestion gateway, and inside Source Network&apos;s open-source{" "}
              <strong>defradb.rs</strong> (Apache-2.0 / MIT) storage engine.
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
                  <li><strong>Cryptographic Merkle Proof</strong>: proves your opt-in status before any buyer query is answered.</li>
                </ul>
              </div>
              <div className="ftd-card-box">
                <span className="ftd-badge" style={{ background: "rgba(185, 28, 28, 0.1)", color: "#991b1b", marginBottom: "0.6em" }}>
                  Hard-Blocked or Isolated (Never Exposed to Buyers)
                </span>
                <ul style={{ paddingLeft: "1.2em", marginBottom: 0 }}>
                  <li><strong>Passwords, PINs, CVV, Card Numbers, SSNs, File Uploads</strong>: hard-dropped inside the browser before any network request is made.</li>
                  <li><strong>Auth / Session / JWT / CSRF Cookies</strong>: automatically stripped by regex blocklist — never captured.</li>
                  <li><strong>Email, Name, Phone, Street Address</strong>: auto-routed into <code>FtdpPiiVault</code>, encrypted per-deployment with AES-256-GCM (HKDF + AAD), and hard-blocked from P2P replication.</li>
                  <li><strong>Spoofed Websites</strong>: blocked with <code>HTTP 403</code> unless the browser <code>Origin</code> matches a DNS TXT verified domain.</li>
                </ul>
              </div>
            </div>

            <div className="ftd-sub-box">
              <h4>Why Source Network <code>defradb.rs</code>?</h4>
              <p style={{ marginBottom: 0 }}>
                FTDP runs on Source Network&apos;s pure-Rust <strong>defradb.rs v0.20.0</strong>{" "}
                (dual-licensed Apache-2.0 / MIT — avoiding restrictive BSL licenses). Every
                anonymized document gets a content-addressed IPFS CID in Regolith storage, supports
                peer-to-peer libp2p replication across Data Union nodes, enforces Local Zanzibar
                Access Control Policies (ACP), and evolves schemas non-destructively via compiled
                WebAssembly (LensVM) transforms.
              </p>
            </div>
          </div>
        )}

        {/* ==================== 4. ECOSYSTEM & COMMENT PROTOCOL ==================== */}
        {topic === "ecosystem" && (
          <div>
            <span className="ftd-badge">OPEN ECOSYSTEM • LAYER 1 &amp; LAYER 2 APPS</span>
            <h1 className="ftd-section-title" style={{ marginTop: "0.35em" }}>
              Community Marketplaces Built on Fair Trade Data
            </h1>
            <p style={{ fontSize: "1.12rem", maxWidth: 840 }}>
              FTDP is an open base layer anyone can plug into. Apps keep their own brand, UI, and
              proprietary business logic while connecting to shared Data Unions and portable
              reputation through the public <code>@ftdp/sdk</code>.
            </p>

            <div className="ftd-market-grid" style={{ marginTop: "1.5em" }}>
              <div className="ftd-card-box">
                <div className="ftd-market-img-wrap" style={{ marginBottom: "0.8em" }}>
                  <img src="/images/market-gaming.jpg" alt="Game Genus" className="ftd-market-img" />
                </div>
                <span className="ftd-badge" style={{ marginBottom: "0.5em" }}>Gaming + Agentic AI</span>
                <h4>Open Knowledgebase for Gaming Community + Agentic AI Coaching</h4>
                <p style={{ fontSize: "0.9rem", color: "var(--ftd-text-light-muted)", marginBottom: 0 }}>
                  Players opt in to share match telemetry, loadouts, and tactics. AI coaching agents
                  license the anonymized union dataset and split payouts back to top contributors.
                </p>
              </div>

              <div className="ftd-card-box">
                <div className="ftd-market-img-wrap" style={{ marginBottom: "0.8em" }}>
                  <img src="/images/market-streamy.webp" alt="Streamy" className="ftd-market-img" />
                </div>
                <span className="ftd-badge" style={{ marginBottom: "0.5em" }}>Video + Ethical Ad Network</span>
                <h4>Fair Trade Data Ad Network + Video Streaming via Decentralized Storage</h4>
                <p style={{ fontSize: "0.9rem", color: "var(--ftd-text-light-muted)", marginBottom: 0 }}>
                  Video files stay fast on CDN/IPFS while consented view receipts (<code>streamy://&lt;cid&gt;</code>)
                  and ad preferences stream through FTDP — rewarding both creators and opted-in viewers.
                </p>
              </div>

              <div className="ftd-card-box">
                <div className="ftd-market-img-wrap" style={{ marginBottom: "0.8em" }}>
                  <img src="/images/market-ttn.png" alt="TTN Discussion Boards" className="ftd-market-img" />
                </div>
                <span className="ftd-badge" style={{ marginBottom: "0.5em" }}>Comment Protocol v1</span>
                <h4>Web 3 Native Discussion Boards for zk Voting + User Karma Data Unions via TTN</h4>
                <p style={{ fontSize: "0.9rem", color: "var(--ftd-text-light-muted)", marginBottom: 0 }}>
                  Reusable discussion threads, star ratings, and upvotes anchored by universal{" "}
                  <code>targetUri</code> links (<code>news://</code>, <code>streamy://</code>) with
                  portable cross-app user karma.
                </p>
              </div>
            </div>

            <div className="ftd-btn-group" style={{ marginTop: "1.8em" }}>
              <button type="button" className="ftd-btn ftd-btn-primary" onClick={onOpenOptIn}>
                Join the FTD Mobile Node Program
              </button>
              <button type="button" className="ftd-btn ftd-btn-outline" onClick={onOpenDevelopers}>
                Read Developer Docs &amp; API
              </button>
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
              An open, verifiable tracker of what is already live in production &amp; Solana Devnet
              today, the final 3 gates to Solana Mainnet-Beta, and the decentralized upgrades planned
              after Mainnet launch.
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
                    "All 6 GitHub Actions CI jobs green (Solidity + 60-step fuzz, SDK, Node 8/8, Cross-stack E2E + Examples, Rust LensVM WASM, Solana Anchor check, Portal build).",
                    "Internal pre-audit security review complete across both Solana programs (checked u128 RPS, Token-2022 owner checks, same-owner multi-ATA guard, rent-exempt reserve checks).",
                  ],
                },
                {
                  badge: "LIVE NOW",
                  live: true,
                  title: "M2: Hardened Node, Source defradb.rs & Portal",
                  items: [
                    "Self-hosted Source Network defradb.rs v0.20.0 (Apache-2.0/MIT — zero Source account required) + ftdp-node live on Railway with persistent volumes (/data/defradb & /data).",
                    "Native Solana Ed25519 wallet auth (/api/v1/auth/solana/nonce + /verify), strict multi-origin CORS, DNS TXT domain lock, and live /sdk/ftdp-snippet.js.",
                    "Standalone Gamma-free site live on Vercel at fairtradedata.xyz.",
                  ],
                },
                {
                  badge: "LIVE ON MAINNET-BETA",
                  live: true,
                  title: "M3–M4: Standalone Solana Mainnet-Beta Data Unions",
                  items: [
                    `Mainnet Admin MultiSplitter (Anchor 0.30.1, checked u128 RPS): ${SOLANA_MAINNET_PROGRAMS.adminUnion.programId}`,
                    `Mainnet SPL Token-2022 Transfer-Hook Union (Anchor 0.32.1 + on-chain IDL): ${SOLANA_MAINNET_PROGRAMS.splUnion.programId}`,
                    `Devnet E2E Verified on hardened ${SOLANA_DEVNET_PROGRAMS.adminUnion.programId} (42M / 28M / 20M lamports, 0 retroactive dilution, 0 dust).`,
                  ],
                },
                {
                  badge: "NEXT MILESTONES",
                  live: false,
                  title: "M5–M6: External Audit, Squads v4 Handover & npm Publish",
                  items: [
                    "Independent External Security Audit: Publish 3rd-party audit report covering Solana programs & privacy firewall (docs/SECURITY-AUDIT-BRIEF.md).",
                    "Squads v4 Multisig Handover: Transition program upgrade authority from single-signer guarded beta to FTDF Squads v4 Multisig.",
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
                  rel="noreferrer"
                >
                  Mainnet Admin Union
                </a>
                <a
                  className="ftd-btn ftd-btn-primary ftd-btn-sm"
                  href={SOLANA_MAINNET_PROGRAMS.splUnion.solscanUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  Mainnet SPL Token-2022 Union
                </a>
                <a
                  className="ftd-btn ftd-btn-outline ftd-btn-sm"
                  href="https://solscan.io/tx/65SMETZon4gB6aXBHb6BrqKzqAwQ24spaRuEHEdAn2HLHtE6uRSQTaiD5mVayJzRfG47jd3BJGunxTjbzqthsdnN?cluster=devnet"
                  target="_blank"
                  rel="noreferrer"
                >
                  Verified Devnet E2E Payout Tx
                </a>
              </div>
            </div>

            {/* Phase 2: Post-Mainnet Protocol Upgrades */}
            <h2 style={{ fontSize: "1.55em", color: "var(--ftd-heading-light)", margin: "1.8em 0 0.45em" }}>
              Phase 2: Post-Mainnet Decentralized Network Upgrades
            </h2>
            <p style={{ fontSize: "0.98rem", color: "var(--ftd-text-light-muted)", maxWidth: 840, marginBottom: "1.1em" }}>
              FTDP launches on Mainnet-Beta with a sovereign, self-hosted Source Network{" "}
              <code>defradb.rs</code> node (requiring zero third-party SaaS accounts). After Mainnet
              launch, the protocol scales progressively toward full multi-operator decentralization:
            </p>

            <div className="ftd-grid-2">
              {[
                {
                  tag: "UPGRADE 1 · STORAGE & P2P",
                  title: "Multi-Node Self-Hosted defradb.rs P2P Mesh",
                  desc: "Community operators and partner apps spin up additional Apache-2.0/MIT defradb.rs nodes linked over libp2p. Anonymized datasets (FtdpAnonRecord, CommentRecord, RatingRecord, VoteRecord) replicate seamlessly across peers while FtdpPiiVault remains strictly local-only and hard-blocked from P2P sync.",
                },
                {
                  tag: "UPGRADE 2 · DECENTRALIZED KMS & ACP",
                  title: "Optional SourceHub L1 & Orbis Threshold KMS",
                  desc: "Gradual, opt-in upgrade path from single-operator KMS + local Zanzibar ACP to Source Network's validator-backed SourceHub L1 for on-chain ACP anchoring and Orbis decentralized threshold key management — eliminating single-operator key custody without breaking existing apps.",
                },
                {
                  tag: "UPGRADE 3 · SCHEMA EVOLUTION",
                  title: "LensVM Zero-Downtime WASM Schema Migrations",
                  desc: "Deploy FTDP's 20 KB Rust LensVM WebAssembly transforms (1.0.0 ↔ 1.1.0 ↔ 2.0.0) directly inside live defradb.rs peers so apps and AI buyers can evolve data schemas on the fly without re-indexing historical datasets or halting ingestion.",
                },
                {
                  tag: "UPGRADE 4 · COMPUTE & ECOSYSTEM UNIONS",
                  title: "Decentralized Compute-to-Data Workers & Flagship Unions",
                  desc: "Expand live SPL Token-2022 Data Unions across Gaming AI Coaching, Streamy Video & Ethical Ads, and TTN Web3 Discussion Boards, paired with permissionless Compute-to-Data worker nodes settled automatically via on-chain escrow.",
                },
                {
                  tag: "UPGRADE 5 · MOBILE & EDGE PRODUCERS",
                  title: "FTD Mobile Producer Nodes & Portable ZK Karma",
                  desc: "Lightweight mobile & browser edge nodes allowing everyday users to verify consent proofs locally, earn FTD rewards passively, and carry zk-verified reputation across every participating FTDP application.",
                },
                {
                  tag: "UPGRADE 6 · FOUNDATION GOVERNANCE",
                  title: "Squads v4 Multisig → Decentralized FTDF Governance",
                  desc: "Progressive handover from the FTDF Squads v4 Multisig to community-governed protocol parameters, transparent 5% public-goods treasury accounting, and open grants for independent Data Union builders.",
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
              <button type="button" className="ftd-btn ftd-btn-primary" onClick={onOpenDevelopers}>
                Explore Developer Docs &amp; Live API
              </button>
              <button type="button" className="ftd-btn ftd-btn-outline" onClick={onOpenOptIn}>
                Join the FTD Node Program
              </button>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
