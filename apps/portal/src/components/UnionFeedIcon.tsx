import React from "react";

export function PanoramaMark({
  size = 18,
  alt = "Panorama Protocol logo",
}: {
  size?: number;
  alt?: string;
}) {
  return (
    <img
      src="/images/unions/panorama.svg?v=2"
      alt={alt}
      width={size}
      height={size}
      style={{
        width: size,
        height: size,
        borderRadius: Math.max(4, Math.round(size * 0.24)),
        display: "inline-block",
        verticalAlign: "-0.22em",
        flexShrink: 0,
      }}
    />
  );
}

export function getUnionCoverSrc(id: string, category?: string): string {
  if (id === "ftdp-panorama-behavioral-ad-union" || id.includes("panorama") || category === "behavioral-ads") {
    return "/images/unions/panorama-cover.jpg?v=2";
  }
  if (id === "du_ecommerce_shopping_intent" || category === "ecommerce-shopping") {
    return "/images/unions/ecommerce-cover.jpg";
  }
  if (id === "du_ai_training_verified" || category === "ai-training-rag") {
    return "/images/unions/ai-training-cover.jpg?v=2";
  }
  if (id === "du_topnews_crypto_pulse" || category === "crypto-news") {
    return "/images/unions/news-crypto-cover.jpg?v=2";
  }
  if (id === "du_ugc_creator_trends" || category === "ugc-creator") {
    return "/images/unions/ugc-creator-cover.jpg";
  }
  return "/images/unions/panorama-cover.jpg?v=2";
}

interface UnionFeedCoverProps {
  id: string;
  category?: string;
  name: string;
  categoryLabel: string;
  freshnessLabel?: string;
}

export function UnionFeedCover({
  id,
  category,
  name,
  categoryLabel,
  freshnessLabel,
}: UnionFeedCoverProps) {
  const src = getUnionCoverSrc(id, category);
  const isPanorama = id === "ftdp-panorama-behavioral-ad-union" || id.includes("panorama");

  return (
    <div
      style={{
        position: "relative",
        width: "100%",
        height: 196,
        overflow: "hidden",
        background: "#f8f4ea",
        borderBottom: "1px solid rgba(15, 44, 64, 0.12)",
      }}
    >
      <img
        src={src}
        alt=""
        aria-hidden="true"
        loading="lazy"
        decoding="async"
        style={{
          width: "100%",
          height: "100%",
          objectFit: "contain",
          objectPosition: "center 62%",
          display: "block",
          padding: "22px 6px 2px",
          boxSizing: "border-box",
        }}
      />

      {/* Top metadata row */}
      <div
        style={{
          position: "absolute",
          top: 10,
          left: 12,
          right: 12,
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
        }}
      >
        <span
          style={{
            fontFamily: "var(--v2-mono)",
            fontSize: "0.64rem",
            fontWeight: 700,
            letterSpacing: "0.06em",
            textTransform: "uppercase",
            color: "#f8fafc",
            background: "rgba(11, 35, 52, 0.9)",
            border: "1px solid rgba(15, 44, 64, 0.18)",
            borderRadius: 999,
            padding: "3.5px 9px",
            boxShadow: "0 4px 10px -6px rgba(15, 44, 64, 0.45)",
          }}
        >
          {categoryLabel}
        </span>
        {freshnessLabel && (
          <span
            style={{
              fontFamily: "var(--v2-mono)",
              fontSize: "0.64rem",
              fontWeight: 600,
              color: "#0f2c40",
              background: "rgba(255, 255, 255, 0.9)",
              border: "1px solid rgba(15, 44, 64, 0.14)",
              borderRadius: 999,
              padding: "3px 9px",
            }}
          >
            {freshnessLabel}
          </span>
        )}
      </div>

      {/* Crisp compact official Panorama Protocol badge tucked in the clean bottom-left margin */}
      {isPanorama && (
        <div
          style={{
            position: "absolute",
            bottom: 8,
            left: 10,
            display: "inline-flex",
            alignItems: "center",
            gap: 7,
            background: "linear-gradient(135deg, rgba(46, 16, 101, 0.94), rgba(15, 5, 43, 0.94))",
            border: "1px solid rgba(196, 181, 253, 0.42)",
            borderRadius: 10,
            padding: "4px 9px 4px 5px",
            boxShadow: "0 8px 18px -8px rgba(46, 16, 101, 0.55)",
          }}
        >
          <img
            src="/images/unions/panorama.svg?v=2"
            alt={`${name} logo`}
            width={24}
            height={24}
            style={{ width: 24, height: 24, borderRadius: 6, display: "block" }}
          />
          <div style={{ display: "grid", gap: 0.5 }}>
            <span
              style={{
                fontFamily: "var(--v2-mono)",
                fontSize: "0.65rem",
                fontWeight: 800,
                letterSpacing: "0.09em",
                color: "#ffffff",
                lineHeight: 1.05,
              }}
            >
              PANORAMA
            </span>
            <span
              style={{
                fontFamily: "var(--v2-mono)",
                fontSize: "0.52rem",
                fontWeight: 600,
                letterSpacing: "0.08em",
                color: "#6ee7b7",
                lineHeight: 1.05,
              }}
            >
              PROTOCOL
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
