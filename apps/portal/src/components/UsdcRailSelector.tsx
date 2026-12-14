import React from "react";
import { UsdcPayoutRail } from "../lib/types";
import { isValidEvmAddress, isValidSolanaAddress } from "../lib/format";

interface UsdcRailSelectorProps {
  value: UsdcPayoutRail;
  onChange: (nextRail: UsdcPayoutRail, suggestedWallet?: string) => void;
  currentWallet: string;
  solanaWallet?: string;
  evmWallet?: string;
  compact?: boolean;
}

export function resolveWalletForRailSwitch(
  nextRail: UsdcPayoutRail,
  currentWallet: string,
  solanaWallet?: string,
  evmWallet?: string
): string {
  const trimmed = currentWallet.trim();
  if (nextRail === "solana-usdc") {
    if (solanaWallet) return solanaWallet;
    return isValidSolanaAddress(trimmed) ? trimmed : "";
  }
  if (evmWallet) return evmWallet;
  return isValidEvmAddress(trimmed) ? trimmed : "";
}

export function UsdcRailSelector({
  value,
  onChange,
  currentWallet,
  solanaWallet,
  evmWallet,
  compact = false,
}: UsdcRailSelectorProps) {
  function handlePick(nextRail: UsdcPayoutRail) {
    const suggested = resolveWalletForRailSwitch(nextRail, currentWallet, solanaWallet, evmWallet);
    onChange(nextRail, suggested);
  }

  return (
    <div className="ftd-grid-2" style={{ gap: compact ? "0.75em" : "0.85em" }}>
      <button
        type="button"
        className={`ftd-rail-card ${value === "solana-usdc" ? "selected" : ""}`}
        aria-pressed={value === "solana-usdc"}
        onClick={() => handlePick("solana-usdc")}
      >
        <span
          style={{
            width: compact ? 32 : 38,
            height: compact ? 32 : 38,
            borderRadius: compact ? 8 : 10,
            flexShrink: 0,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            background: "linear-gradient(135deg, #1B3446, #325F7B)",
            color: "#FDE68A",
            fontWeight: 700,
            fontSize: compact ? "0.74rem" : "0.82rem",
          }}
        >
          SOL
        </span>
        <div style={{ flex: 1 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
            <strong style={{ color: "var(--ftd-heading-light)", fontSize: compact ? "0.9rem" : "0.96rem" }}>
              USDC on Solana
            </strong>
            {!compact && (
              <span className="ftd-badge live" style={{ fontSize: "0.68rem" }}>
                Recommended
              </span>
            )}
          </div>
          {!compact && (
            <div style={{ fontSize: "0.8rem", color: "var(--ftd-text-light-muted)", marginTop: "0.25em" }}>
              Instant O(1) payouts directly from the Solana USDC vault · &lt;$0.001 fee
            </div>
          )}
        </div>
      </button>

      <button
        type="button"
        className={`ftd-rail-card ${value === "ethereum-usdc" ? "selected" : ""}`}
        aria-pressed={value === "ethereum-usdc"}
        onClick={() => handlePick("ethereum-usdc")}
      >
        <span
          style={{
            width: compact ? 32 : 38,
            height: compact ? 32 : 38,
            borderRadius: compact ? 8 : 10,
            flexShrink: 0,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            background: "linear-gradient(135deg, #334155, #475569)",
            color: "#E2E8F0",
            fontWeight: 700,
            fontSize: compact ? "0.74rem" : "0.82rem",
          }}
        >
          ETH
        </span>
        <div style={{ flex: 1 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
            <strong style={{ color: "var(--ftd-heading-light)", fontSize: compact ? "0.9rem" : "0.96rem" }}>
              USDC on Ethereum
            </strong>
            {!compact && (
              <span className="ftd-badge" style={{ fontSize: "0.68rem" }}>
                0x Wallet
              </span>
            )}
          </div>
          {!compact && (
            <div style={{ fontSize: "0.8rem", color: "var(--ftd-text-light-muted)", marginTop: "0.25em" }}>
              Stored in Solana USDC vault · routed to your Ethereum 0x wallet
            </div>
          )}
        </div>
      </button>
    </div>
  );
}
