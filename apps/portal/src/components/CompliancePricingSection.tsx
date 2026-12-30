import React, { useEffect, useState } from "react";

export type CompliancePaidPlanId = "growth-usdc" | "enterprise-usdc";
export type ComplianceBillingInterval = "month" | "year";

const PLAN_PRICING = {
  "growth-usdc": {
    monthly: 99,
    annualTotal: 1009.8,
    annualMonthlyEquiv: 84.15,
    annualSavings: 178.2,
  },
  "enterprise-usdc": {
    monthly: 599,
    annualTotal: 6109.8,
    annualMonthlyEquiv: 509.15,
    annualSavings: 1078.2,
  },
} as const;

function fmtUsd(amount: number): string {
  return Number.isInteger(amount)
    ? `$${amount.toLocaleString("en-US")}`
    : `$${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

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
  defaultInterval?: ComplianceBillingInterval;
  onSelectFree: () => void;
  onSelectPaid: (planId: CompliancePaidPlanId, billingInterval: ComplianceBillingInterval) => void;
  onSelectCard?: (planId: CompliancePaidPlanId, billingInterval: ComplianceBillingInterval) => void;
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
  defaultInterval = "month",
  onSelectFree,
  onSelectPaid,
  onSelectCard,
}: CompliancePricingSectionProps) {
  const [interval, setInterval] = useState<ComplianceBillingInterval>(defaultInterval);
  useEffect(() => {
    setInterval(defaultInterval);
  }, [defaultInterval]);
  const isAnnual = interval === "year";
  const isPreview = mode === "preview";
  const showCardOption = stripeEnabled && (isPreview || Boolean(onSelectCard));

  const growth = PLAN_PRICING["growth-usdc"];
  const enterprise = PLAN_PRICING["enterprise-usdc"];

  return (
    <div>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "space-between",
          alignItems: "flex-end",
          gap: 14,
          marginBottom: 16,
        }}
      >
        <div style={{ maxWidth: 680 }}>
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

        <div
          role="group"
          aria-label="Billing interval"
          style={{
            display: "inline-flex",
            padding: 4,
            borderRadius: 999,
            background: "rgba(18, 78, 115, 0.08)",
            border: "1px solid rgba(18, 78, 115, 0.16)",
            gap: 4,
          }}
        >
          <button
            type="button"
            aria-pressed={!isAnnual}
            onClick={() => setInterval("month")}
            style={{
              border: "none",
              cursor: "pointer",
              borderRadius: 999,
              padding: "6px 14px",
              fontSize: "0.78rem",
              fontWeight: 700,
              background: !isAnnual ? "#ffffff" : "transparent",
              color: !isAnnual ? "var(--v2-navy)" : "var(--v2-slate)",
              boxShadow: !isAnnual ? "0 1px 4px rgba(15, 23, 42, 0.12)" : "none",
            }}
          >
            Monthly
          </button>
          <button
            type="button"
            aria-pressed={isAnnual}
            onClick={() => setInterval("year")}
            style={{
              border: "none",
              cursor: "pointer",
              borderRadius: 999,
              padding: "6px 14px",
              fontSize: "0.78rem",
              fontWeight: 700,
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              background: isAnnual ? "#0f766e" : "transparent",
              color: isAnnual ? "#ffffff" : "var(--v2-slate)",
              boxShadow: isAnnual ? "0 1px 4px rgba(15, 118, 110, 0.25)" : "none",
            }}
          >
            <span>Annual</span>
            <span
              style={{
                fontSize: "0.66rem",
                fontWeight: 800,
                padding: "2px 6px",
                borderRadius: 999,
                background: isAnnual ? "rgba(255,255,255,0.22)" : "rgba(16,185,129,0.16)",
                color: isAnnual ? "#ffffff" : "#047857",
              }}
            >
              Save 15%
            </span>
          </button>
        </div>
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
              <li>All 8 merchant plugins &amp; snippet v1.8.0</li>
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
            <div style={{ marginBottom: 10 }}>
              <div style={{ fontSize: "1.6rem", fontWeight: 800, color: "var(--v2-navy)" }}>
                {isAnnual ? fmtUsd(growth.annualMonthlyEquiv) : fmtUsd(growth.monthly)}{" "}
                <span style={{ fontSize: "0.8rem", fontWeight: 600, color: "var(--v2-slate)" }}>
                  {stripeEnabled ? (isAnnual ? "USD / mo equiv" : "USD / mo") : isAnnual ? "USDC / mo equiv" : "USDC / 30d"}
                </span>
              </div>
              {isAnnual && (
                <div style={{ fontSize: "0.75rem", fontWeight: 600, color: "#059669", marginTop: 2 }}>
                  <span style={{ textDecoration: "line-through", color: "var(--v2-slate)", marginRight: 6 }}>
                    {fmtUsd(growth.monthly)}/mo
                  </span>
                  Billed {fmtUsd(growth.annualTotal)}/yr · Save {fmtUsd(growth.annualSavings)}
                </div>
              )}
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
                disabled={!isPreview && checkoutBusy}
                onClick={() => (isPreview ? onSelectPaid("growth-usdc", interval) : onSelectCard?.("growth-usdc", interval))}
              >
                {isPreview
                  ? isAnnual
                    ? `Get Growth — ${fmtUsd(growth.annualTotal)}/yr →`
                    : "Get Growth — $99/mo →"
                  : checkoutBusy && checkoutPlanId === "growth-usdc" && checkoutRail === "stripe"
                  ? "Opening Stripe Checkout..."
                  : isSignedIn
                  ? isAnnual
                    ? `Pay with Card — ${fmtUsd(growth.annualTotal)}/yr →`
                    : "Pay with Card — $99/mo →"
                  : isAnnual
                  ? `Sign In to Buy (${fmtUsd(growth.annualTotal)}/yr) →`
                  : "Sign In to Buy ($99/mo) →"}
              </button>
            )}
            <button
              type="button"
              className={`v2-btn ${showCardOption ? "v2-btn-outline" : "v2-btn-primary"} v2-btn-sm`}
              style={{ width: "100%" }}
              disabled={!isPreview && checkoutBusy}
              onClick={() => onSelectPaid("growth-usdc", interval)}
            >
              {isPreview
                ? showCardOption
                  ? `Or pay with Solana USDC (${isAnnual ? `${fmtUsd(growth.annualTotal)}/yr` : "$99"}) →`
                  : isAnnual
                  ? `Get Growth — ${fmtUsd(growth.annualTotal)} USDC/yr →`
                  : "Get Growth — $99 USDC →"
                : checkoutBusy && checkoutPlanId === "growth-usdc" && checkoutRail === "usdc"
                ? "Creating Invoice..."
                : activePlanId === "growth-usdc"
                ? isAnnual
                  ? `Renew +365 Days (${fmtUsd(growth.annualTotal)} USDC) →`
                  : "Renew +30 Days ($99 USDC) →"
                : showCardOption
                ? `Or pay with Solana USDC (${isAnnual ? `${fmtUsd(growth.annualTotal)}/yr` : "$99"}) →`
                : isSignedIn
                ? isAnnual
                  ? `Buy Growth — ${fmtUsd(growth.annualTotal)} USDC/yr →`
                  : "Buy Growth — $99 USDC →"
                : isAnnual
                ? `Sign In to Buy (${fmtUsd(growth.annualTotal)} USDC/yr) →`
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
            <div style={{ marginBottom: 10 }}>
              <div style={{ fontSize: "1.6rem", fontWeight: 800, color: "var(--v2-navy)" }}>
                {isAnnual ? fmtUsd(enterprise.annualMonthlyEquiv) : fmtUsd(enterprise.monthly)}{" "}
                <span style={{ fontSize: "0.8rem", fontWeight: 600, color: "var(--v2-slate)" }}>
                  {stripeEnabled ? (isAnnual ? "USD / mo equiv" : "USD / mo") : isAnnual ? "USDC / mo equiv" : "USDC / 30d"}
                </span>
              </div>
              {isAnnual && (
                <div style={{ fontSize: "0.75rem", fontWeight: 600, color: "#059669", marginTop: 2 }}>
                  <span style={{ textDecoration: "line-through", color: "var(--v2-slate)", marginRight: 6 }}>
                    {fmtUsd(enterprise.monthly)}/mo
                  </span>
                  Billed {fmtUsd(enterprise.annualTotal)}/yr · Save {fmtUsd(enterprise.annualSavings)}
                </div>
              )}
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
                disabled={!isPreview && checkoutBusy}
                onClick={() => (isPreview ? onSelectPaid("enterprise-usdc", interval) : onSelectCard?.("enterprise-usdc", interval))}
              >
                {isPreview
                  ? isAnnual
                    ? `Get Enterprise — ${fmtUsd(enterprise.annualTotal)}/yr →`
                    : "Get Enterprise — $599/mo →"
                  : checkoutBusy && checkoutPlanId === "enterprise-usdc" && checkoutRail === "stripe"
                  ? "Opening Stripe Checkout..."
                  : isSignedIn
                  ? isAnnual
                    ? `Pay with Card — ${fmtUsd(enterprise.annualTotal)}/yr →`
                    : "Pay with Card — $599/mo →"
                  : isAnnual
                  ? `Sign In to Buy (${fmtUsd(enterprise.annualTotal)}/yr) →`
                  : "Sign In to Buy ($599/mo) →"}
              </button>
            )}
            <button
              type="button"
              className={`v2-btn ${showCardOption ? "v2-btn-outline" : "v2-btn-gold"} v2-btn-sm`}
              style={{ width: "100%" }}
              disabled={!isPreview && checkoutBusy}
              onClick={() => onSelectPaid("enterprise-usdc", interval)}
            >
              {isPreview
                ? showCardOption
                  ? `Or pay with Solana USDC (${isAnnual ? `${fmtUsd(enterprise.annualTotal)}/yr` : "$599"}) →`
                  : isAnnual
                  ? `Get Enterprise — ${fmtUsd(enterprise.annualTotal)} USDC/yr →`
                  : "Get Enterprise — $599 USDC →"
                : checkoutBusy && checkoutPlanId === "enterprise-usdc" && checkoutRail === "usdc"
                ? "Creating Invoice..."
                : activePlanId === "enterprise-usdc"
                ? isAnnual
                  ? `Renew +365 Days (${fmtUsd(enterprise.annualTotal)} USDC) →`
                  : "Renew +30 Days ($599 USDC) →"
                : showCardOption
                ? `Or pay with Solana USDC (${isAnnual ? `${fmtUsd(enterprise.annualTotal)}/yr` : "$599"}) →`
                : isSignedIn
                ? isAnnual
                  ? `Buy Enterprise — ${fmtUsd(enterprise.annualTotal)} USDC/yr →`
                  : "Buy Enterprise — $599 USDC →"
                : isAnnual
                ? `Sign In to Buy (${fmtUsd(enterprise.annualTotal)} USDC/yr) →`
                : "Sign In to Buy ($599 USDC) →"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
