import React, { useEffect, useMemo, useState } from "react";
import { cleanBaseUrl, safeNodeFetch } from "../lib/api";
import { DEFAULT_NODE_URL } from "../lib/constants";
import { fetchWithTimeout } from "../lib/safeUrls";
import {
  defaultPlans,
  FALLBACK_UNIONS,
  type LiveUnionItem,
  type SubscriptionPlan,
} from "./DataUnionsPage";
import type { CheckoutTier } from "./DataUnionCheckoutPage";
import { PanoramaMark } from "./UnionFeedIcon";

export interface DataFeedsPricingPageProps {
  nodeUrl?: string;
  onOpenCheckout: (unionId: string, tier: CheckoutTier) => void;
  onOpenDataUnions: (section?: "unions" | "passes" | "public-goods") => void;
  onOpenPrivateUnions: () => void;
  onOpenCleanRooms: () => void;
  onOpenDevelopers: () => void;
  onOpenDpa: () => void;
  onOpenDataAttacks: () => void;
}

interface PublicGoodSummary {
  id: string;
  name: string;
  category: string;
  description: string;
  licenseSpdx: string;
  priceUsdc: 0;
  queryCount?: number;
}

const PILOT_ISSUE_URL =
  "https://github.com/COMMENTZRUS/fair-trade-data-protocol/issues/new?title=30-Day%20Data%20Feed%20Pilot%20Request";

const CATEGORY_BADGES: Record<string, string> = {
  "behavioral-ads": "Shopping & Ads",
  "ecommerce-shopping": "E-Commerce",
  "ai-training-rag": "AI Training & RAG",
  "crypto-news": "News & Crypto",
  "ugc-creator": "Creators & UGC",
};

function formatUsdc(val: number | undefined): string {
  if (typeof val !== "number" || !Number.isFinite(val)) return "$0.00";
  return Number.isInteger(val) ? `$${val.toLocaleString("en-US")}` : `$${val.toFixed(2)}`;
}

function formatPlanDuration(durationSec: number): string {
  if (durationSec <= 86_400) return "24 hours";
  if (durationSec <= 86_400 * 31) return "30 days";
  return "365 days";
}

function getUnionPlans(union: LiveUnionItem): SubscriptionPlan[] {
  if (Array.isArray(union.subscriptionPlans) && union.subscriptionPlans.length >= 3) {
    return union.subscriptionPlans;
  }
  return defaultPlans(union.pricePerQueryUsdc || 0.25);
}

function planForTier(union: LiveUnionItem, tier: CheckoutTier): SubscriptionPlan {
  const plans = getUnionPlans(union);
  return plans.find((p) => p.tier === tier) || defaultPlans(union.pricePerQueryUsdc || 0.25).find((p) => p.tier === tier)!;
}

function handleAnchorNav(cb: () => void) {
  return (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    cb();
  };
}

export function DataFeedsPricingPage({
  nodeUrl,
  onOpenCheckout,
  onOpenDataUnions,
  onOpenPrivateUnions,
  onOpenCleanRooms,
  onOpenDevelopers,
  onOpenDpa,
  onOpenDataAttacks,
}: DataFeedsPricingPageProps) {
  const baseUrl = cleanBaseUrl(nodeUrl || DEFAULT_NODE_URL);

  const sortedFallback = useMemo(
    () => [...FALLBACK_UNIONS].sort((a, b) => (a.pricePerQueryUsdc || 0) - (b.pricePerQueryUsdc || 0)),
    []
  );
  const [unions, setUnions] = useState<LiveUnionItem[]>(sortedFallback);
  const [liveLoaded, setLiveLoaded] = useState(false);
  const [selectedUnionId, setSelectedUnionId] = useState<string>(sortedFallback[0].id);
  const [publicGoods, setPublicGoods] = useState<PublicGoodSummary[]>([]);
  const [stripeCardLive, setStripeCardLive] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [unionsRes, pgRes, stripeRes] = await Promise.all([
          safeNodeFetch(baseUrl, "/v1/x402/unions", { method: "GET" }),
          fetchWithTimeout(`${baseUrl}/v1/public-goods/datasets`),
          safeNodeFetch(baseUrl, "/v1/billing/stripe/status", { method: "GET" }),
        ]);

        if (!cancelled && unionsRes.ok) {
          const json = (await unionsRes.json()) as { data?: unknown[]; unions?: unknown[] };
          const rawList = Array.isArray(json.data)
            ? json.data
            : Array.isArray(json.unions)
            ? json.unions
            : [];
          if (rawList.length > 0) {
            const parsed = rawList
              .filter(
                (u): u is LiveUnionItem =>
                  Boolean(u && typeof u === "object" && typeof (u as LiveUnionItem).id === "string")
              )
              .sort((a, b) => (a.pricePerQueryUsdc || 0) - (b.pricePerQueryUsdc || 0));
            if (parsed.length > 0) {
              setUnions(parsed);
              setLiveLoaded(true);
              setSelectedUnionId((prev) => (parsed.some((u) => u.id === prev) ? prev : parsed[0].id));
            }
          }
        }

        if (!cancelled && pgRes.ok) {
          const pgJson = (await pgRes.json()) as { datasets?: unknown[] };
          if (Array.isArray(pgJson.datasets)) {
            setPublicGoods(
              pgJson.datasets.filter(
                (d): d is PublicGoodSummary =>
                  Boolean(d && typeof d === "object" && typeof (d as PublicGoodSummary).id === "string")
              )
            );
          }
        }

        if (!cancelled && stripeRes.ok) {
          const sJson = (await stripeRes.json()) as {
            stripeEnabled?: boolean;
            stripeWebhookConfigured?: boolean;
          };
          setStripeCardLive(Boolean(sJson.stripeEnabled && sJson.stripeWebhookConfigured));
        }
      } catch {
        // Keep standard catalog fallback cleanly labeled as non-live
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [baseUrl]);

  const activeUnion = useMemo(
    () => unions.find((u) => u.id === selectedUnionId) || unions[0] || FALLBACK_UNIONS[0],
    [unions, selectedUnionId]
  );

  const activePlans = useMemo(() => getUnionPlans(activeUnion), [activeUnion]);

  const totalSignals = useMemo(
    () => unions.reduce((sum, u) => sum + (u.stats?.signalCount || 0), 0),
    [unions]
  );

  const totalSeats = useMemo(
    () => unions.reduce((sum, u) => sum + (u.contributorCount || 0), 0),
    [unions]
  );

  return (
    <main style={{ background: "#f7f3ea", minHeight: "85vh" }}>
      {/* ==================== HERO ==================== */}
      <section
        style={{
          background: "linear-gradient(155deg, #061b29 0%, #0d3247 55%, #114358 100%)",
          color: "#ffffff",
          padding: "56px 0 46px",
          borderBottom: "1px solid rgba(104, 199, 189, 0.25)",
        }}
      >
        <div className="v2-container">
          <div style={{ maxWidth: 820 }}>
            <div
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 8,
                fontFamily: "var(--v2-mono)",
                fontSize: "0.74rem",
                fontWeight: 700,
                letterSpacing: "0.08em",
                textTransform: "uppercase",
                color: "#99f6e4",
                marginBottom: 14,
              }}
            >
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: "50%",
                  background: liveLoaded ? "#22c55e" : "#f5b947",
                  display: "inline-block",
                }}
                aria-hidden="true"
              />
              {liveLoaded ? "Live Feed Catalog & Pricing" : "Standard Feed Catalog & Pricing"}
              {" · "}Zero Tokens Required
            </div>

            <h1
              style={{
                fontFamily: "var(--ftd-font-display)",
                fontSize: "clamp(2rem, 4.1vw, 3.1rem)",
                fontWeight: 800,
                letterSpacing: "-0.025em",
                lineHeight: 1.09,
                margin: "0 0 14px",
                color: "#ffffff",
              }}
            >
              Zero-PII Data Feeds &amp; Transparent Pricing
            </h1>

            <p
              style={{
                fontSize: "1.06rem",
                lineHeight: 1.58,
                color: "rgba(222, 238, 248, 0.9)",
                margin: "0 0 24px",
                maxWidth: 700,
              }}
            >
              Buy verified, anonymous web intent feeds for ads, Snowflake/BigQuery pipelines, and AI
              agents. Pay per query over HTTP x402 or grab a fixed-quota pass —{" "}
              <strong style={{ color: "#fde09b" }}>96.5%</strong> flows directly to participating
              websites in USDC.
            </p>

            <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
              <button
                type="button"
                className="v2-btn v2-btn-gold v2-btn-lg"
                onClick={() => document.getElementById("feed-pricing-matrix")?.scrollIntoView({ behavior: "smooth" })}
              >
                Compare All Feed Prices ↓
              </button>
              <a
                href="/data-unions"
                className="v2-btn v2-btn-glass v2-btn-lg"
                onClick={handleAnchorNav(() => onOpenDataUnions("unions"))}
              >
                Preview Free k≥20 Samples
              </a>
              <a
                href="/developers"
                className="v2-btn v2-btn-glass v2-btn-lg"
                onClick={handleAnchorNav(onOpenDevelopers)}
              >
                API &amp; MCP Docs
              </a>
            </div>
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(175px, 1fr))",
              gap: 12,
              marginTop: 30,
            }}
          >
            {[
              { label: "Live Paid Feeds", value: `${unions.length}`, sub: `+ ${publicGoods.length || 2} free public-goods pools` },
              {
                label: "Consented Signals",
                value: liveLoaded ? totalSignals.toLocaleString("en-US") : "Live on load",
                sub: liveLoaded ? `${totalSeats.toLocaleString("en-US")} contributor seats` : "Fetched from active node",
              },
              { label: "Personal Info Shared", value: "0 Bytes", sub: "k≥20 + Discrete Gaussian DP" },
              {
                label: "Revenue Split",
                value: "96.5% / 3.5%",
                sub: stripeCardLive ? "USDC (x402) · Card / Invoice" : "USDC (x402) · Enterprise Invoice",
              },
            ].map((stat) => (
              <div
                key={stat.label}
                style={{
                  background: "rgba(9, 32, 46, 0.7)",
                  border: "1px solid rgba(148, 210, 224, 0.22)",
                  borderRadius: 14,
                  padding: "14px 16px",
                }}
              >
                <div
                  style={{
                    fontFamily: "var(--v2-mono)",
                    fontSize: "0.68rem",
                    fontWeight: 700,
                    letterSpacing: "0.06em",
                    textTransform: "uppercase",
                    color: "#93c5fd",
                    marginBottom: 4,
                  }}
                >
                  {stat.label}
                </div>
                <div style={{ fontSize: "1.45rem", fontWeight: 800, color: "#ffffff", lineHeight: 1.15 }}>
                  {stat.value}
                </div>
                <div style={{ fontSize: "0.76rem", color: "rgba(218, 234, 244, 0.78)", marginTop: 4 }}>
                  {stat.sub}
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ==================== FULL FEED PRICING MATRIX (ALL FEEDS FIRST) ==================== */}
      <section id="feed-pricing-matrix" className="v2-band v2-band-sand" style={{ scrollMarginTop: 84, paddingTop: 42, paddingBottom: 38 }}>
        <div className="v2-container">
          <h2 className="v2-section-h2" style={{ marginBottom: 6 }}>
            Compare All {unions.length} Live Data Union Feeds
          </h2>
          <p className="v2-section-lead" style={{ maxWidth: 740 }}>
            Every feed enforces <code>piiFields: 0</code>, <code>k≥20</code> suppression, and
            Discrete Gaussian differential privacy before results leave the node. Click any row to
            inspect its full pass breakdown below.
          </p>

          <div className="v2-card" style={{ overflowX: "auto", padding: 0 }}>
            <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 780, fontSize: "0.88rem" }}>
              <thead>
                <tr style={{ background: "#0b2232", color: "#e6f2f8", textAlign: "left" }}>
                  <th style={{ padding: "14px 16px" }}>Data Feed</th>
                  <th style={{ padding: "14px 12px" }}>Category</th>
                  <th style={{ padding: "14px 12px" }}>Per Query</th>
                  <th style={{ padding: "14px 12px" }}>24h Pass (100q)</th>
                  <th style={{ padding: "14px 12px" }}>30d Pass (1,500q)</th>
                  <th style={{ padding: "14px 12px" }}>Annual (25,000q)</th>
                  <th style={{ padding: "14px 16px", textAlign: "right" }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {unions.map((u, idx) => {
                  const p24 = planForTier(u, "24h");
                  const p30 = planForTier(u, "30d");
                  const pYear = planForTier(u, "annual");
                  const selected = u.id === activeUnion.id;
                  return (
                    <tr
                      key={u.id}
                      onClick={() => setSelectedUnionId(u.id)}
                      style={{
                        borderTop: idx > 0 ? "1px solid rgba(18, 78, 115, 0.14)" : undefined,
                        background: selected ? "#f0f9ff" : "#ffffff",
                        cursor: "pointer",
                      }}
                    >
                      <td style={{ padding: "14px 16px", verticalAlign: "top" }}>
                        <div style={{ fontWeight: 700, color: "var(--v2-navy)", display: "flex", alignItems: "center", gap: 7 }}>
                          {selected ? "● " : ""}
                          {u.id.includes("panorama") && <PanoramaMark size={18} alt="" />}
                          <span>{u.name}</span>
                        </div>
                        <div style={{ fontSize: "0.76rem", color: "var(--v2-slate)", marginTop: 3 }}>
                          <code>{u.id}</code>
                          {liveLoaded && typeof u.stats?.signalCount === "number" && (
                            <>
                              {" · "}
                              {u.stats.signalCount.toLocaleString("en-US")} signals
                              {typeof u.contributorCount === "number" && u.contributorCount > 0 && (
                                <> · {u.contributorCount} seats</>
                              )}
                            </>
                          )}
                        </div>
                      </td>
                      <td style={{ padding: "14px 12px", color: "var(--v2-slate)", whiteSpace: "nowrap" }}>
                        {CATEGORY_BADGES[u.category] || u.category}
                      </td>
                      <td style={{ padding: "14px 12px", fontFamily: "var(--v2-mono)", fontWeight: 700, color: "var(--v2-navy)", whiteSpace: "nowrap" }}>
                        {formatUsdc(u.pricePerQueryUsdc)}
                      </td>
                      <td style={{ padding: "14px 12px", fontFamily: "var(--v2-mono)", color: "var(--v2-navy)", whiteSpace: "nowrap" }}>
                        {formatUsdc(p24.priceUsdc)}
                      </td>
                      <td style={{ padding: "14px 12px", fontFamily: "var(--v2-mono)", fontWeight: 700, color: "#0369a1", whiteSpace: "nowrap" }}>
                        {formatUsdc(p30.priceUsdc)}
                      </td>
                      <td style={{ padding: "14px 12px", fontFamily: "var(--v2-mono)", color: "#0f766e", fontWeight: 700, whiteSpace: "nowrap" }}>
                        {formatUsdc(pYear.priceUsdc)}
                      </td>
                      <td style={{ padding: "14px 16px", textAlign: "right", whiteSpace: "nowrap" }}>
                        <a
                          href={`/union-checkout?union=${encodeURIComponent(u.id)}&tier=30d`}
                          className="v2-btn v2-btn-primary v2-btn-sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                            e.preventDefault();
                            onOpenCheckout(u.id, "30d");
                          }}
                        >
                          Checkout →
                        </a>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p style={{ margin: "12px 0 0", fontSize: "0.82rem", color: "var(--v2-slate)" }}>
            Want to inspect schema-exact rows before buying?{" "}
            <a
              href="/data-unions"
              style={{ color: "#0369a1", fontWeight: 700, textDecoration: "underline" }}
              onClick={handleAnchorNav(() => onOpenDataUnions("unions"))}
            >
              Fetch a free $0.00 k≥20 sample on Live Data Unions →
            </a>
          </p>
        </div>
      </section>

      {/* ==================== TIER SELECTOR & PASS CARDS ==================== */}
      <section className="v2-band v2-band-cream" style={{ paddingTop: 40, paddingBottom: 42 }}>
        <div className="v2-container">
          <div style={{ marginBottom: 18 }}>
            <h2 className="v2-section-h2" style={{ marginBottom: 6, display: "flex", alignItems: "center", gap: 9, flexWrap: "wrap" }}>
              {activeUnion.id.includes("panorama") && <PanoramaMark size={24} alt="" />}
              <span>Pass Breakdown: {activeUnion.name}</span>
            </h2>
            <p className="v2-section-lead" style={{ margin: "0 0 14px", maxWidth: 680 }}>
              Switch feeds below to view exact per-query and fixed-quota pass pricing. Every pass
              includes REST API access, remote MCP tool calls, and warehouse exports.
            </p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }} role="tablist" aria-label="Choose Data Union feed">
              {unions.map((u) => {
                const selected = u.id === activeUnion.id;
                return (
                  <button
                    key={u.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => setSelectedUnionId(u.id)}
                    style={{
                      padding: "8px 14px",
                      borderRadius: 999,
                      border: selected ? "1.5px solid #0284c7" : "1px solid rgba(18, 78, 115, 0.24)",
                      background: selected ? "#0284c7" : "#ffffff",
                      color: selected ? "#ffffff" : "var(--v2-navy)",
                      fontSize: "0.82rem",
                      fontWeight: 700,
                      cursor: "pointer",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 7,
                    }}
                  >
                    <span>{CATEGORY_BADGES[u.category] || u.name}</span>
                    <span
                      style={{
                        fontFamily: "var(--v2-mono)",
                        fontSize: "0.74rem",
                        opacity: selected ? 0.95 : 0.78,
                      }}
                    >
                      {formatUsdc(u.pricePerQueryUsdc)}/q
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(235px, 1fr))",
              gap: 16,
            }}
          >
            {/* Pay-Per-Query card */}
            <article
              className="v2-card"
              style={{
                padding: 22,
                display: "flex",
                flexDirection: "column",
                borderTop: "4px solid #64748b",
              }}
            >
              <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.72rem", fontWeight: 700, color: "#475569", marginBottom: 6 }}>
                HTTP X402 · ON-DEMAND
              </div>
              <h3 style={{ margin: "0 0 6px", color: "var(--v2-navy)", fontSize: "1.18rem" }}>
                Pay-Per-Query
              </h3>
              <div style={{ fontSize: "2rem", fontWeight: 800, color: "var(--v2-navy)", lineHeight: 1.1 }}>
                {formatUsdc(activeUnion.pricePerQueryUsdc)}
                <span style={{ fontSize: "0.86rem", fontWeight: 600, color: "var(--v2-slate)" }}> / query</span>
              </div>
              <p style={{ fontSize: "0.85rem", color: "var(--v2-slate)", lineHeight: 1.5, margin: "10px 0 14px" }}>
                Ideal for autonomous AI agents and bursty workloads. No account or recurring commitment.
              </p>
              <ul style={{ listStyle: "none", padding: 0, margin: "0 0 18px", display: "grid", gap: 7, fontSize: "0.84rem", color: "var(--v2-navy)" }}>
                <li>✓ Instant USDC settlement on Solana</li>
                <li>✓ Cryptographic <code>FTDP_CONSENT_V1</code> receipt</li>
                <li>✓ Zero PII, <code>k≥20</code> enforced</li>
              </ul>
              <div style={{ marginTop: "auto" }}>
                <a
                  href="/developers"
                  className="v2-btn v2-btn-outline"
                  style={{ width: "100%", textAlign: "center" }}
                  onClick={handleAnchorNav(onOpenDevelopers)}
                >
                  View x402 API Docs
                </a>
              </div>
            </article>

            {/* 24h / 30d / Annual Pass cards */}
            {activePlans.map((plan) => {
              const isPro = plan.tier === "30d";
              const perQuery = plan.queryQuota > 0 ? plan.priceUsdc / plan.queryQuota : 0;
              return (
                <article
                  key={plan.tier}
                  className="v2-card"
                  style={{
                    padding: 22,
                    display: "flex",
                    flexDirection: "column",
                    border: isPro ? "2px solid #0284c7" : undefined,
                    borderTop: isPro
                      ? "4px solid #0284c7"
                      : plan.tier === "annual"
                      ? "4px solid #0f766e"
                      : "4px solid #e49c30",
                    background: isPro ? "#f4faff" : "#ffffff",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 6 }}>
                    <span
                      style={{
                        fontFamily: "var(--v2-mono)",
                        fontSize: "0.72rem",
                        fontWeight: 700,
                        color: isPro ? "#0369a1" : plan.tier === "annual" ? "#0f766e" : "#9a6308",
                      }}
                    >
                      {formatPlanDuration(plan.durationSec).toUpperCase()}
                    </span>
                    {isPro && (
                      <span
                        style={{
                          fontFamily: "var(--v2-mono)",
                          fontSize: "0.66rem",
                          fontWeight: 700,
                          color: "#ffffff",
                          background: "#0284c7",
                          borderRadius: 999,
                          padding: "2px 8px",
                        }}
                      >
                        MOST POPULAR
                      </span>
                    )}
                  </div>
                  <h3 style={{ margin: "0 0 6px", color: "var(--v2-navy)", fontSize: "1.18rem" }}>
                    {plan.label}
                  </h3>
                  <div style={{ fontSize: "2rem", fontWeight: 800, color: "var(--v2-navy)", lineHeight: 1.1 }}>
                    {formatUsdc(plan.priceUsdc)}
                    <span style={{ fontSize: "0.86rem", fontWeight: 600, color: "var(--v2-slate)" }}> USDC</span>
                  </div>
                  <div style={{ fontSize: "0.8rem", color: "#0f766e", fontWeight: 700, marginTop: 4 }}>
                    ~{formatUsdc(perQuery)} effective per query
                  </div>
                  <ul style={{ listStyle: "none", padding: 0, margin: "14px 0 18px", display: "grid", gap: 7, fontSize: "0.84rem", color: "var(--v2-navy)" }}>
                    <li>✓ <strong>{plan.queryQuota.toLocaleString("en-US")}</strong> included queries</li>
                    <li>✓ REST API, remote MCP &amp; warehouse exports</li>
                    <li>✓ 96.5% split to participating publishers</li>
                    <li>✓ {stripeCardLive ? "USDC or Card / ACH / Invoice" : "Instant USDC checkout"}</li>
                  </ul>
                  <div style={{ marginTop: "auto" }}>
                    <a
                      href={`/union-checkout?union=${encodeURIComponent(activeUnion.id)}&tier=${plan.tier}`}
                      className={isPro ? "v2-btn v2-btn-primary" : "v2-btn v2-btn-gold"}
                      style={{ width: "100%", textAlign: "center", fontWeight: 700 }}
                      onClick={handleAnchorNav(() => onOpenCheckout(activeUnion.id, plan.tier))}
                    >
                      Select {plan.label} →
                    </a>
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      </section>

      {/* ==================== DELIVERY CHANNELS & FREE TIER ==================== */}
      <section className="v2-band v2-band-sand">
        <div className="v2-container">
          <h2 className="v2-section-h2" style={{ marginBottom: 6 }}>
            Every Way to Consume Data Feeds
          </h2>
          <p className="v2-section-lead" style={{ maxWidth: 720 }}>
            Use the same pass or API key across direct REST calls, autonomous AI agent tooling, and
            cloud data warehouse ingestion pipelines.
          </p>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
              gap: 16,
              marginBottom: 28,
            }}
          >
            {[
              {
                title: "REST API & x402",
                badge: "INSTANT",
                desc: "Query JSON aggregates directly or automate per-request micropayments using HTTP 402 + Solana USDC.",
                code: "/v1/x402/unions/:id/query",
                ctaLabel: "Open API Docs →",
                href: "/developers",
                action: onOpenDevelopers,
              },
              {
                title: "Remote MCP for AI Agents",
                badge: "AGENT READY",
                desc: "Zero-config agent discovery manifest and scoped tool definitions for research, RAG, and buying agents.",
                code: "/.well-known/agent.json",
                ctaLabel: "Explore MCP Setup →",
                href: "/developers",
                action: onOpenDevelopers,
              },
              {
                title: "Warehouse Exports",
                badge: "SNOWFLAKE · BQ",
                desc: "Stream manifest metadata, NDJSON, or CSV directly into Snowflake, BigQuery, Databricks, or S3-compatible buckets.",
                code: "/v1/exports/unions/:id/data.ndjson",
                ctaLabel: "See Export Guides →",
                href: "/data-unions",
                action: () => onOpenDataUnions("unions"),
              },
              {
                title: "Free Public-Goods Pools",
                badge: "$0.00 OPEN",
                desc: "Access zero-PII open benchmark datasets with full k≥20 suppression and FTDP_CONSENT_V1 receipts at zero cost.",
                code: `${publicGoods.length || 2} free datasets`,
                ctaLabel: "Browse Free Pools →",
                href: "/data-unions",
                action: () => onOpenDataUnions("public-goods"),
              },
            ].map((ch) => (
              <div key={ch.title} className="v2-card" style={{ padding: 20, display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.7rem", fontWeight: 700, color: "#0f766e" }}>
                  {ch.badge}
                </div>
                <h3 style={{ margin: 0, fontSize: "1.08rem", color: "var(--v2-navy)" }}>{ch.title}</h3>
                <p style={{ margin: 0, fontSize: "0.86rem", color: "var(--v2-slate)", lineHeight: 1.5 }}>{ch.desc}</p>
                <code style={{ fontSize: "0.76rem", color: "#0369a1", background: "#f0f9ff", padding: "5px 8px", borderRadius: 6 }}>
                  {ch.code}
                </code>
                <div style={{ marginTop: "auto", paddingTop: 6 }}>
                  <a
                    href={ch.href}
                    style={{ fontSize: "0.84rem", fontWeight: 700, color: "var(--v2-navy)", textDecoration: "underline" }}
                    onClick={handleAnchorNav(ch.action)}
                  >
                    {ch.ctaLabel}
                  </a>
                </div>
              </div>
            ))}
          </div>

          {/* Enterprise / Custom / Pilot CTA Banner */}
          <div className="v2-band-dark v2-cta-banner" style={{ marginTop: 0 }}>
            <div style={{ maxWidth: 620 }}>
              <h2 className="v2-section-h2" style={{ color: "#ffffff", marginBottom: 8 }}>
                Need a Private Alliance, Clean Room, or 30-Day Pilot?
              </h2>
              <p style={{ color: "rgba(235, 245, 250, 0.84)", margin: 0, lineHeight: 1.55 }}>
                Launch invite-only partner feeds, match overlapping audiences without sharing raw
                emails, or arrange custom invoice billing &amp; SLA volumes backed by our Enterprise DPA.
              </p>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
              <a
                href={PILOT_ISSUE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="v2-btn v2-btn-gold v2-btn-lg"
              >
                Request a 30-Day Pilot ↗
              </a>
              <a
                href="/private-unions"
                className="v2-btn v2-btn-glass v2-btn-lg"
                onClick={handleAnchorNav(onOpenPrivateUnions)}
              >
                Private Unions
              </a>
              <a
                href="/clean-rooms"
                className="v2-btn v2-btn-glass v2-btn-lg"
                onClick={handleAnchorNav(onOpenCleanRooms)}
              >
                Clean Rooms
              </a>
              <a
                href="/dpa"
                className="v2-btn v2-btn-glass v2-btn-lg"
                onClick={handleAnchorNav(onOpenDpa)}
              >
                Enterprise DPA
              </a>
              <a
                href="/data-attacks"
                className="v2-btn v2-btn-glass v2-btn-lg"
                onClick={handleAnchorNav(onOpenDataAttacks)}
              >
                Privacy Defenses
              </a>
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}
