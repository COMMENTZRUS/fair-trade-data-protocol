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
      src="/images/unions/panorama.svg"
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
    return "/images/unions/panorama-cover.jpg";
  }
  if (id === "du_ecommerce_shopping_intent" || category === "ecommerce-shopping") {
    return "/images/unions/ecommerce-cover.jpg";
  }
  if (id === "du_ai_training_verified" || category === "ai-training-rag") {
    return "/images/unions/ai-training-cover.jpg";
  }
  if (id === "du_topnews_crypto_pulse" || category === "crypto-news") {
    return "/images/unions/news-crypto-cover.jpg";
  }
  if (id === "du_ugc_creator_trends" || category === "ugc-creator") {
    return "/images/unions/ugc-creator-cover.jpg";
  }
  return "/images/unions/panorama-cover.jpg";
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
        height: 164,
        overflow: "hidden",
        background: "#071825",
        borderBottom: "1px solid rgba(15, 23, 42, 0.12)",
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
          objectFit: "cover",
          objectPosition: "center 44%",
          display: "block",
        }}
      />
      <div
        aria-hidden="true"
        style={{
          position: "absolute",
          inset: 0,
          background:
            "linear-gradient(180deg, rgba(4, 16, 26, 0.42) 0%, rgba(4, 16, 26, 0.08) 45%, rgba(4, 16, 26, 0.56) 100%)",
          pointerEvents: "none",
        }}
      />

      {/* Top metadata row */}
      <div
        style={{
          position: "absolute",
          top: 12,
          left: 14,
          right: 14,
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
        }}
      >
        <span
          style={{
            fontFamily: "var(--v2-mono)",
            fontSize: "0.66rem",
            fontWeight: 700,
            letterSpacing: "0.06em",
            textTransform: "uppercase",
            color: "#e6f6fa",
            background: "rgba(6, 23, 36, 0.62)",
            backdropFilter: "blur(8px)",
            WebkitBackdropFilter: "blur(8px)",
            border: "1px solid rgba(190, 232, 242, 0.24)",
            borderRadius: 999,
            padding: "4px 10px",
          }}
        >
          {categoryLabel}
        </span>
        {freshnessLabel && (
          <span
            style={{
              fontFamily: "var(--v2-mono)",
              fontSize: "0.66rem",
              fontWeight: 600,
              color: "#e2f1f6",
              background: "rgba(6, 23, 36, 0.58)",
              backdropFilter: "blur(8px)",
              WebkitBackdropFilter: "blur(8px)",
              border: "1px solid rgba(190, 232, 242, 0.18)",
              borderRadius: 999,
              padding: "4px 9px",
            }}
          >
            {freshnessLabel}
          </span>
        )}
      </div>

      {/* Prominent official Panorama Protocol logo overlay on the Panorama feed cover */}
      {isPanorama && (
        <div
          style={{
            position: "absolute",
            bottom: 16,
            left: 18,
            display: "inline-flex",
            alignItems: "center",
            gap: 11,
            background: "rgba(6, 18, 30, 0.68)",
            backdropFilter: "blur(10px)",
            WebkitBackdropFilter: "blur(10px)",
            border: "1px solid rgba(255, 255, 255, 0.22)",
            borderRadius: 12,
            padding: "8px 14px 8px 9px",
            boxShadow: "0 10px 24px -10px rgba(0, 0, 0, 0.65)",
          }}
        >
          <img
            src="/images/unions/panorama.svg"
            alt={`${name} logo`}
            width={34}
            height={34}
            style={{ width: 34, height: 34, borderRadius: 8, display: "block" }}
          />
          <div style={{ display: "grid", gap: 1 }}>
            <span
              style={{
                fontFamily: "var(--v2-mono)",
                fontSize: "0.78rem",
                fontWeight: 800,
                letterSpacing: "0.1em",
                color: "#ffffff",
                lineHeight: 1.1,
              }}
            >
              PANORAMA
            </span>
            <span
              style={{
                fontFamily: "var(--v2-mono)",
                fontSize: "0.6rem",
                fontWeight: 600,
                letterSpacing: "0.08em",
                color: "#99f6e4",
                lineHeight: 1.1,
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
