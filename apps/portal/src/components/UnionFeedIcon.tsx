import React from "react";

interface UnionFeedIconProps {
  id: string;
  category?: string;
  name?: string;
  size?: number;
}

export function UnionFeedIcon({ id, category, name, size = 44 }: UnionFeedIconProps) {
  const radius = Math.round(size * 0.25);
  const iconSize = Math.round(size * 0.56);

  // Official Panorama Protocol emblem (from panoramaprotocol.com/favicon.svg)
  if (id === "ftdp-panorama-behavioral-ad-union" || id.includes("panorama")) {
    return (
      <span
        style={{
          width: size,
          height: size,
          borderRadius: radius,
          overflow: "hidden",
          flexShrink: 0,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#0B1220",
          border: "1px solid rgba(15, 23, 42, 0.16)",
          boxShadow: "0 6px 14px -8px rgba(11, 18, 32, 0.55)",
        }}
      >
        <img
          src="/images/unions/panorama.svg"
          alt={name ? `${name} logo` : "Panorama Protocol logo"}
          width={size}
          height={size}
          style={{ width: "100%", height: "100%", display: "block", objectFit: "cover" }}
        />
      </span>
    );
  }

  // E-Commerce & Shopping Intent
  if (id === "du_ecommerce_shopping_intent" || category === "ecommerce-shopping") {
    return (
      <span
        aria-hidden="true"
        style={{
          width: size,
          height: size,
          borderRadius: radius,
          flexShrink: 0,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          background: "linear-gradient(135deg, #b45309 0%, #f59e0b 100%)",
          boxShadow: "0 6px 14px -8px rgba(180, 83, 9, 0.65)",
        }}
      >
        <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" stroke="#ffffff" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z" />
          <path d="M3 6h18" />
          <path d="M16 10a4 4 0 0 1-8 0" />
        </svg>
      </span>
    );
  }

  // Verified AI Training & RAG
  if (id === "du_ai_training_verified" || category === "ai-training-rag") {
    return (
      <span
        aria-hidden="true"
        style={{
          width: size,
          height: size,
          borderRadius: radius,
          flexShrink: 0,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          background: "linear-gradient(135deg, #312e81 0%, #6366f1 100%)",
          boxShadow: "0 6px 14px -8px rgba(67, 56, 202, 0.65)",
        }}
      >
        <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" stroke="#ffffff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="6" y="6" width="12" height="12" rx="2.5" />
          <path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 15h3M1 9h3M1 15h3" />
          <circle cx="12" cy="12" r="2.2" fill="#fde68a" stroke="none" />
        </svg>
      </span>
    );
  }

  // News, Media & Crypto Pulse
  if (id === "du_topnews_crypto_pulse" || category === "crypto-news") {
    return (
      <span
        aria-hidden="true"
        style={{
          width: size,
          height: size,
          borderRadius: radius,
          flexShrink: 0,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          background: "linear-gradient(135deg, #075985 0%, #0ea5e9 100%)",
          boxShadow: "0 6px 14px -8px rgba(3, 105, 161, 0.65)",
        }}
      >
        <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" stroke="#ffffff" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
          <path d="M2 12h3.5l2.5-7 4 14 3-9 2 4H22" />
        </svg>
      </span>
    );
  }

  // Creator & Community Trends
  if (id === "du_ugc_creator_trends" || category === "ugc-creator") {
    return (
      <span
        aria-hidden="true"
        style={{
          width: size,
          height: size,
          borderRadius: radius,
          flexShrink: 0,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          background: "linear-gradient(135deg, #0f766e 0%, #14b8a6 100%)",
          boxShadow: "0 6px 14px -8px rgba(15, 118, 110, 0.65)",
        }}
      >
        <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" stroke="#ffffff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="2" y="4" width="20" height="16" rx="3.5" />
          <polygon points="10 9 16 12 10 15 10 9" fill="#ffffff" stroke="none" />
        </svg>
      </span>
    );
  }

  // Default fallback for custom/future Data Unions
  return (
    <span
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        flexShrink: 0,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        background: "linear-gradient(135deg, #0f293b 0%, #1e4b66 100%)",
        boxShadow: "0 6px 14px -8px rgba(15, 41, 59, 0.6)",
      }}
    >
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" stroke="#8ee0d6" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <ellipse cx="12" cy="5" rx="8" ry="3" />
        <path d="M4 5v6c0 1.66 3.58 3 8 3s8-1.34 8-3V5" />
        <path d="M4 11v6c0 1.66 3.58 3 8 3s8-1.34 8-3v-6" />
      </svg>
    </span>
  );
}
