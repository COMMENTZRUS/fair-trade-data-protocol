import React, { useState } from "react";
import { ENTERPRISE_CONSENT_MAILTO, ENTERPRISE_CONTACT_EMAIL } from "../lib/constants";

export type ComplianceCreditPackId = "pack-200" | "pack-2000";

export const FREE_LIFETIME_RECORDS = 50_000;
export const PAYG_MAX_MONTHLY_RECORDS = 150_000;
export const PAYG_PRICE_PER_RECORD_USD = 0.01;

const CREDIT_PACKS: Array<{
  id: ComplianceCreditPackId;
  amountUsd: number;
  records: number;
  label: string;
}> = [
  { id: "pack-200", amountUsd: 200, records: 20_000, label: "$200 Pack" },
  { id: "pack-2000", amountUsd: 2_000, records: 200_000, label: "$2,000 Pack" },
];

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
  checkoutPackId?: ComplianceCreditPackId | null;
  checkoutRail?: "stripe" | "usdc" | null;
  creditBalanceRecords?: number;
  freeUsed?: number;
  marginBottom?: number;
  onSelectFree: () => void;
  onBuyCreditsUsdc?: (packId: ComplianceCreditPackId) => void;
  onBuyCreditsCard?: (packId: ComplianceCreditPackId) => void;
  onCopyEmail?: (email: string) => void;
  /** @deprecated Kept optional for untouched LandingPage.legacy.tsx compatibility */
  onSelectPaid?: (...args: unknown[]) => void;
}

export function CompliancePricingSection({
  mode = "checkout",
  gridId = "pricing",
  stripeEnabled = false,
  isSignedIn = false,
  checkoutBusy = false,
  checkoutPackId = null,
  checkoutRail = null,
  creditBalanceRecords,
  freeUsed,
  marginBottom = 0,
  onSelectFree,
  onBuyCreditsUsdc,
  onBuyCreditsCard,
  onCopyEmail,
}: CompliancePricingSectionProps) {
  const isPreview = mode === "preview";
  const showCardOption = stripeEnabled && (isPreview || Boolean(onBuyCreditsCard));
  const [estimatedRecords, setEstimatedRecords] = useState(40_000);
  const [copiedEmail, setCopiedEmail] = useState(false);

  const estimatedOngoingUsd = estimatedRecords * PAYG_PRICE_PER_RECORD_USD;
  const starterBillable = Math.max(0, estimatedRecords - FREE_LIFETIME_RECORDS);
  const estimatedStarterUsd = starterBillable * PAYG_PRICE_PER_RECORD_USD;

  const handleCopyEmail = () => {
    if (onCopyEmail) {
      onCopyEmail(ENTERPRISE_CONTACT_EMAIL);
    } else if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(ENTERPRISE_CONTACT_EMAIL).catch(() => {});
    }
    setCopiedEmail(true);
    window.setTimeout(() => setCopiedEmail(false), 1800);
  };

  return (
    <div>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "space-between",
          alignItems: "flex-end",
          gap: 14,
          marginBottom: 18,
        }}
      >
        <div style={{ maxWidth: 740 }}>
          <h2 className="v2-section-h2" style={{ marginBottom: 6 }}>
            Simple Usage-Based Consent Pricing
          </h2>
          <p className="v2-section-lead" style={{ margin: 0 }}>
            <strong>First 50,000 records free</strong>. Beyond that, pay just{" "}
            <strong>$0.01 per record</strong> using prepaid{" "}
            <strong>$200 (20,000 records)</strong> or <strong>$2,000 (200,000 records)</strong> packs
            {stripeEnabled ? " in Card (Stripe) or Solana USDC" : " in Solana USDC (or Card once enabled)"}.
            Credits never expire.
          </p>
        </div>
      </div>

      {/* Live Cost Estimator */}
      <div
        className="v2-card"
        style={{
          padding: "16px 20px",
          marginBottom: 16,
          background: "#ffffff",
          border: "1px solid rgba(18, 78, 115, 0.16)",
        }}
      >
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 12,
            marginBottom: 8,
          }}
        >
          <div>
            <div style={{ fontSize: "0.78rem", fontWeight: 700, color: "var(--v2-slate)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
              Usage Cost Estimator
            </div>
            <div style={{ fontSize: "1.02rem", fontWeight: 700, color: "var(--v2-navy)" }}>
              {estimatedRecords.toLocaleString("en-US")} records / month
            </div>
          </div>
          <div style={{ textAlign: "right" }}>
            <div style={{ fontSize: "1.45rem", fontWeight: 800, color: estimatedOngoingUsd === 0 ? "#059669" : "var(--v2-navy)", lineHeight: 1.1 }}>
              {fmtUsd(estimatedOngoingUsd)}
              <span style={{ fontSize: "0.8rem", fontWeight: 600, color: "var(--v2-slate)" }}> / mo ongoing</span>
            </div>
            <div style={{ fontSize: "0.75rem", color: "#059669", fontWeight: 600 }}>
              {starterBillable === 0
                ? "Starter allowance: $0 (covered by first 50,000 free records)"
                : `After 50,000 one-time free records: ${fmtUsd(estimatedStarterUsd)} first batch`}
            </div>
          </div>
        </div>
        <input
          type="range"
          min={0}
          max={PAYG_MAX_MONTHLY_RECORDS}
          step={5_000}
          value={estimatedRecords}
          aria-label="Estimate monthly consent records"
          onChange={(e) => setEstimatedRecords(Number(e.target.value))}
          style={{ width: "100%", accentColor: "#0f766e", cursor: "pointer" }}
        />
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.72rem", color: "var(--v2-slate)", marginTop: 2 }}>
          <span>0</span>
          <span>50k (Starter Free)</span>
          <span>100k ($1,000/mo)</span>
          <span>150k ($1,500/mo · Max PAYG)</span>
        </div>
      </div>

      {/* 2-Plan Grid */}
      <div id={gridId} className="v2-grid-2" style={{ gap: 16, marginBottom }}>
        {/* Plan 1: Pay-As-You-Go */}
        <div
          className="v2-card"
          style={{
            padding: 24,
            borderTop: "4px solid #10b981",
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            gap: 16,
          }}
        >
          <div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
              <span className="v2-pill live">First 50,000 Records Free</span>
              <span className="v2-pill aqua">Credits Never Expire</span>
            </div>
            <h3 style={{ margin: "0 0 6px", color: "var(--v2-navy)", fontSize: "1.28rem" }}>
              Pay-As-You-Go
            </h3>
            <div style={{ display: "flex", alignItems: "baseline", gap: 6, marginBottom: 4 }}>
              <span style={{ fontSize: "2rem", fontWeight: 800, color: "#059669", lineHeight: 1.05 }}>
                $0.01
              </span>
              <span style={{ fontSize: "0.95rem", fontWeight: 600, color: "var(--v2-slate)" }}>
                / record
              </span>
            </div>
            <div style={{ fontSize: "0.88rem", fontWeight: 700, color: "#059669", marginBottom: 10 }}>
              First 50,000 records free
            </div>
            <p style={{ margin: "0 0 14px", fontSize: "0.84rem", color: "var(--v2-slate)", lineHeight: 1.5 }}>
              Built for growing Shopify, WordPress, and web apps up to{" "}
              <strong>150,000 opt-ins/month</strong>. No monthly minimum — top up only after your
              first 50,000 free records.
            </p>

            {typeof freeUsed === "number" && (
              <div
                style={{
                  padding: "10px 12px",
                  borderRadius: 10,
                  background: "#ecfdf5",
                  border: "1px solid #a7f3d0",
                  fontSize: "0.8rem",
                  color: "#065f46",
                  marginBottom: 12,
                  display: "flex",
                  flexWrap: "wrap",
                  justifyContent: "space-between",
                  gap: 6,
                }}
              >
                <span>
                  Starter free used: <strong>{Math.min(freeUsed, FREE_LIFETIME_RECORDS).toLocaleString("en-US")} / 50,000</strong>
                </span>
                <span>
                  Credit balance:{" "}
                  <strong>
                    {(creditBalanceRecords || 0).toLocaleString("en-US")} records ({fmtUsd((creditBalanceRecords || 0) * PAYG_PRICE_PER_RECORD_USD)})
                  </strong>
                </span>
              </div>
            )}

            <ul style={{ margin: 0, paddingLeft: 18, fontSize: "0.85rem", color: "var(--v2-slate)", lineHeight: 1.7 }}>
              <li><strong>First 50,000 records free</strong> (one-time starter allowance)</li>
              <li><strong>$0.01 per record</strong> after that (up to 150,000 / month)</li>
              <li>
                Prepaid chunks: <strong>$200 (20k records)</strong> or <strong>$2,000 (200k records)</strong>
              </li>
              <li>
                <code>/.well-known/ftdp-consent.json</code> manifest &amp; Open-Loop Suppression
              </li>
              <li>All 8 merchant plugins, Send-Gate API &amp; Quiet OfferBox</li>
            </ul>
          </div>

          <div style={{ display: "grid", gap: 10 }}>
            <button
              type="button"
              className="v2-btn v2-btn-primary"
              style={{ width: "100%" }}
              onClick={onSelectFree}
            >
              {isPreview
                ? "Start Free (First 50,000 Records) →"
                : isSignedIn
                ? "Open Studio (50,000 Free Records) →"
                : "Start Free (First 50,000 Records) →"}
            </button>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 8 }}>
              {CREDIT_PACKS.map((pack) => {
                const isThisBusy = !isPreview && checkoutBusy && checkoutPackId === pack.id;
                return (
                  <div
                    key={pack.id}
                    style={{
                      padding: 10,
                      borderRadius: 10,
                      background: "var(--v2-sand)",
                      border: "1px solid var(--v2-border)",
                      display: "grid",
                      gap: 6,
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 4 }}>
                      <strong style={{ fontSize: "0.95rem", color: "var(--v2-navy)" }}>
                        {pack.label}
                      </strong>
                      <span style={{ fontSize: "0.72rem", color: "#0f766e", fontWeight: 700 }}>
                        {pack.records.toLocaleString("en-US")} rec
                      </span>
                    </div>
                    {showCardOption && (
                      <button
                        type="button"
                        className="v2-btn v2-btn-outline v2-btn-sm"
                        style={{ width: "100%" }}
                        disabled={!isPreview && checkoutBusy}
                        onClick={() =>
                          isPreview ? onSelectFree() : onBuyCreditsCard?.(pack.id)
                        }
                      >
                        {isThisBusy && checkoutRail === "stripe"
                          ? "Opening Stripe..."
                          : `Card — ${fmtUsd(pack.amountUsd)}`}
                      </button>
                    )}
                    <button
                      type="button"
                      className="v2-btn v2-btn-outline v2-btn-sm"
                      style={{ width: "100%" }}
                      disabled={!isPreview && checkoutBusy}
                      onClick={() =>
                        isPreview
                          ? (onBuyCreditsUsdc ? onBuyCreditsUsdc(pack.id) : onSelectFree())
                          : onBuyCreditsUsdc?.(pack.id)
                      }
                    >
                      {isThisBusy && checkoutRail === "usdc"
                        ? "Creating Invoice..."
                        : isSignedIn || isPreview
                        ? `USDC — ${fmtUsd(pack.amountUsd)}`
                        : `Sign In (${fmtUsd(pack.amountUsd)} USDC)`}
                    </button>
                  </div>
                );
              })}
            </div>
            <div style={{ fontSize: "0.74rem", color: "var(--v2-slate)", textAlign: "center" }}>
              Credits roll over month-to-month and never expire. Both Solana USDC and Stripe Card buy the exact same $0.01/record balance.
            </div>
          </div>
        </div>

        {/* Plan 2: Enterprise */}
        <div
          className="v2-card"
          style={{
            padding: 24,
            borderTop: "4px solid #f59e0b",
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            gap: 16,
            background: "linear-gradient(180deg, #fffdf8 0%, #ffffff 100%)",
          }}
        >
          <div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
              <span className="v2-pill gold">150,000+ records / mo</span>
              <span className="v2-pill aqua">Custom SLA &amp; Invoicing</span>
            </div>
            <h3 style={{ margin: "0 0 6px", color: "var(--v2-navy)", fontSize: "1.28rem" }}>
              Enterprise
            </h3>
            <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginBottom: 6 }}>
              <span style={{ fontSize: "2rem", fontWeight: 800, color: "var(--v2-navy)", lineHeight: 1.05 }}>
                Custom Pricing
              </span>
            </div>
            <p style={{ margin: "0 0 14px", fontSize: "0.84rem", color: "var(--v2-slate)", lineHeight: 1.5 }}>
              For high-volume brands, agencies, and platforms processing over{" "}
              <strong>150,000 consent records per month</strong> with dedicated compliance and audit
              requirements.
            </p>
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: "0.85rem", color: "var(--v2-slate)", lineHeight: 1.7 }}>
              <li>
                <strong>150,000+ opt-ins / month</strong> with volume discounts
              </li>
              <li>Custom ACH / Wire / Card / USDC invoicing (Net-30 available)</li>
              <li>Managed Blind Email Relay &amp; up to 50 sub-processor Deletion Certificates</li>
              <li>Dedicated Groth16 + Arweave + Solana Memo audit packs</li>
              <li>EU AI Act Art. 53 training lineage certificates</li>
              <li>Federated DefraDB read/verify replica &amp; priority engineering SLA</li>
            </ul>
          </div>

          <div style={{ display: "grid", gap: 8 }}>
            <a
              href={ENTERPRISE_CONSENT_MAILTO}
              className="v2-btn v2-btn-gold"
              style={{ width: "100%", textAlign: "center", fontWeight: 700 }}
            >
              Contact Us for Custom Pricing →
            </a>
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                justifyContent: "center",
                alignItems: "center",
                gap: 8,
                fontSize: "0.78rem",
                color: "var(--v2-slate)",
              }}
            >
              <code>{ENTERPRISE_CONTACT_EMAIL}</code>
              <button
                type="button"
                className="v2-btn v2-btn-outline v2-btn-sm"
                style={{ padding: "2px 8px", fontSize: "0.72rem" }}
                onClick={handleCopyEmail}
              >
                {copiedEmail ? "Copied" : "Copy"}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
