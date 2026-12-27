import React from "react";

export type CompliancePaidPlanId = "growth-usdc" | "enterprise-usdc";

interface CompliancePricingSectionProps {
  mode?: "checkout" | "preview";
  gridId?: string;
  activePlanId?: string;
  stripeEnabled?: boolean;
  isSignedIn?: boolean;
  checkoutBusy?: boolean;
  checkoutPlanId?: string | null;
  checkoutRail?: "stripe" | "usdc" | null;
  marginBottom?: number;
  onSelectFree: () => void;
  onSelectPaid: (planId: CompliancePaidPlanId) => void;
  onSelectCard?: (planId: CompliancePaidPlanId) => void;
}

export function CompliancePricingSection({
  mode = "checkout",
  gridId = "pricing",
  activePlanId,
  stripeEnabled = false,
  isSignedIn = false,
  checkoutBusy = false,
  checkoutPlanId = null,
  checkoutRail = null,
  marginBottom = 0,
  onSelectFree,
  onSelectPaid,
  onSelectCard,
}: CompliancePricingSectionProps) {
  const isPreview = mode === "preview";
  const showCardOption = stripeEnabled && (isPreview || Boolean(onSelectCard));

  return (
    <div>
      <div style={{ marginBottom: 14 }}>
        <span className="v2-eyebrow">Simple Pricing · Free Forever to Start · Zero Utility Tokens</span>
        <h2 className="v2-section-h2" style={{ marginBottom: 6 }}>
          Free &ldquo;Let&rsquo;s Encrypt&rdquo; Tier for Every Website
        </h2>
        <p className="v2-section-lead" style={{ margin: 0 }}>
          Basic consent receipts, domain manifests, and suppression lists are free forever so privacy
          becomes the web default.{" "}
          {stripeEnabled
            ? "Paid tiers settle in US Dollars (Card via Stripe or USDC on Solana)."
            : "Paid tiers settle strictly in US Dollars (USDC)."}
        </p>
      </div>

      <div id={gridId} className="v2-grid-3" style={{ gap: 14, marginBottom }}>
        <div
          className="v2-card"
          style={{
            padding: 20,
            borderTop: "4px solid #10b981",
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            gap: 14,
          }}
        >
          <div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
              <span className="v2-pill live">Forever Free</span>
              {activePlanId === "free-community" && <span className="v2-pill aqua">Active Plan</span>}
            </div>
            <h3 style={{ margin: "0 0 4px", color: "var(--v2-navy)" }}>Community Free</h3>
            <div style={{ fontSize: "1.6rem", fontWeight: 800, color: "#059669", marginBottom: 10 }}>
              $0{" "}
              <span style={{ fontSize: "0.8rem", fontWeight: 600, color: "var(--v2-slate)" }}>
                / year
              </span>
            </div>
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: "0.83rem", color: "var(--v2-slate)", lineHeight: 1.65 }}>
              <li>Up to 10,000 consent records / year (enforced)</li>
              <li>
                <code>/.well-known/ftdp-consent.json</code> manifest
              </li>
              <li>Open-Loop Suppression blacklist feed</li>
              <li>All 8 merchant plugins &amp; snippet v1.7.0</li>
              <li>Zero-email Quiet OfferBox campaigns</li>
            </ul>
          </div>
          <button
            type="button"
            className="v2-btn v2-btn-outline v2-btn-sm"
            style={{ width: "100%" }}
            onClick={onSelectFree}
          >
            {isPreview
              ? "Start Free Today →"
              : isSignedIn
              ? "Open Studio (Free Tier) →"
              : "Start Free Today →"}
          </button>
        </div>

        <div
          className="v2-card"
          style={{
            padding: 20,
            borderTop: "4px solid #0ea5e9",
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            gap: 14,
          }}
        >
          <div>
            {activePlanId === "growth-usdc" && (
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
                <span className="v2-pill live">Active Plan</span>
              </div>
            )}
            <h3 style={{ margin: "0 0 4px", color: "var(--v2-navy)" }}>Growth Compliance</h3>
            <div style={{ fontSize: "1.6rem", fontWeight: 800, color: "var(--v2-navy)", marginBottom: 10 }}>
              $99{" "}
              <span style={{ fontSize: "0.8rem", fontWeight: 600, color: "var(--v2-slate)" }}>
                {stripeEnabled ? "USD / mo" : "USDC / 30d"}
              </span>
            </div>
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: "0.83rem", color: "var(--v2-slate)", lineHeight: 1.65 }}>
              <li>500,000 timestamped records / mo</li>
              <li>Real-time Send-Gate &amp; quiet-hours API</li>
              <li>BYO carrier / FCC RND timestamp gating</li>
              <li>Deletion Certificates (up to 10 processors)</li>
              <li>5,000 Blind Email Relay sends / mo</li>
            </ul>
          </div>
          <div style={{ display: "grid", gap: 6 }}>
            {showCardOption && (
              <button
                type="button"
                className="v2-btn v2-btn-primary v2-btn-sm"
                style={{ width: "100%" }}
                disabled={!isPreview && checkoutBusy && checkoutPlanId === "growth-usdc"}
                onClick={() => (isPreview ? onSelectPaid("growth-usdc") : onSelectCard?.("growth-usdc"))}
              >
                {isPreview
                  ? "Get Growth — $99/mo →"
                  : checkoutBusy && checkoutPlanId === "growth-usdc" && checkoutRail === "stripe"
                  ? "Opening Stripe Checkout..."
                  : isSignedIn
                  ? "Pay with Card — $99/mo →"
                  : "Sign In to Buy ($99/mo) →"}
              </button>
            )}
            <button
              type="button"
              className={`v2-btn ${showCardOption ? "v2-btn-outline" : "v2-btn-primary"} v2-btn-sm`}
              style={{ width: "100%" }}
              disabled={!isPreview && checkoutBusy && checkoutPlanId === "growth-usdc"}
              onClick={() => onSelectPaid("growth-usdc")}
            >
              {isPreview
                ? showCardOption
                  ? "Or pay with Solana USDC →"
                  : "Get Growth — $99 USDC →"
                : checkoutBusy && checkoutPlanId === "growth-usdc" && checkoutRail === "usdc"
                ? "Creating Invoice..."
                : activePlanId === "growth-usdc"
                ? "Renew +30 Days ($99 USDC) →"
                : showCardOption
                ? "Or pay with Solana USDC ($99) →"
                : isSignedIn
                ? "Buy Growth — $99 USDC →"
                : "Sign In to Buy ($99 USDC) →"}
            </button>
          </div>
        </div>

        <div
          className="v2-card"
          style={{
            padding: 20,
            borderTop: "4px solid #f59e0b",
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            gap: 14,
          }}
        >
          <div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
              <span className="v2-pill gold">{stripeEnabled ? "Card or Solana USDC" : "Solana USDC · x402"}</span>
              {activePlanId === "enterprise-usdc" && <span className="v2-pill live">Active Plan</span>}
            </div>
            <h3 style={{ margin: "0 0 4px", color: "var(--v2-navy)" }}>Enterprise &amp; Regulatory</h3>
            <div style={{ fontSize: "1.6rem", fontWeight: 800, color: "var(--v2-navy)", marginBottom: 10 }}>
              $599{" "}
              <span style={{ fontSize: "0.8rem", fontWeight: 600, color: "var(--v2-slate)" }}>
                {stripeEnabled ? "USD / mo" : "USDC / 30d"}
              </span>
            </div>
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: "0.83rem", color: "var(--v2-slate)", lineHeight: 1.65 }}>
              <li>5,000,000 timestamped records / mo</li>
              <li>100,000 Blind Email Relay sends / mo</li>
              <li>Deletion Certificates (up to 50 processors)</li>
              <li>Groth16 + Arweave + Solana audits</li>
              <li>EU AI Act Art. 53 training lineage certs</li>
            </ul>
          </div>
          <div style={{ display: "grid", gap: 6 }}>
            {showCardOption && (
              <button
                type="button"
                className="v2-btn v2-btn-gold v2-btn-sm"
                style={{ width: "100%" }}
                disabled={!isPreview && checkoutBusy && checkoutPlanId === "enterprise-usdc"}
                onClick={() => (isPreview ? onSelectPaid("enterprise-usdc") : onSelectCard?.("enterprise-usdc"))}
              >
                {isPreview
                  ? "Get Enterprise — $599/mo →"
                  : checkoutBusy && checkoutPlanId === "enterprise-usdc" && checkoutRail === "stripe"
                  ? "Opening Stripe Checkout..."
                  : isSignedIn
                  ? "Pay with Card — $599/mo →"
                  : "Sign In to Buy ($599/mo) →"}
              </button>
            )}
            <button
              type="button"
              className={`v2-btn ${showCardOption ? "v2-btn-outline" : "v2-btn-gold"} v2-btn-sm`}
              style={{ width: "100%" }}
              disabled={!isPreview && checkoutBusy && checkoutPlanId === "enterprise-usdc"}
              onClick={() => onSelectPaid("enterprise-usdc")}
            >
              {isPreview
                ? showCardOption
                  ? "Or pay with Solana USDC →"
                  : "Get Enterprise — $599 USDC →"
                : checkoutBusy && checkoutPlanId === "enterprise-usdc" && checkoutRail === "usdc"
                ? "Creating Invoice..."
                : activePlanId === "enterprise-usdc"
                ? "Renew +30 Days ($599 USDC) →"
                : showCardOption
                ? "Or pay with Solana USDC ($599) →"
                : isSignedIn
                ? "Buy Enterprise — $599 USDC →"
                : "Sign In to Buy ($599 USDC) →"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
