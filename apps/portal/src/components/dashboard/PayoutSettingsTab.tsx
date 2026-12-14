import React, { useState } from "react";
import { SOLANA_MAINNET_PROGRAMS } from "../../lib/constants";
import { isValidPayoutWallet, truncateAddress } from "../../lib/format";
import { UsdcPayoutRail } from "../../lib/types";
import { UsdcRailSelector } from "../UsdcRailSelector";

interface PayoutSettingsTabProps {
  editName: string;
  setEditName: (v: string) => void;
  editRail: UsdcPayoutRail;
  setEditRail: (v: UsdcPayoutRail) => void;
  editWallet: string;
  setEditWallet: (v: string) => void;
  solanaWallet: string;
  evmWallet: string;
  savingSettings: boolean;
  confirmDelete: boolean;
  setConfirmDelete: (v: boolean) => void;
  onSaveSettings: (e: React.FormEvent) => void;
  onDeleteConfirmed: () => void;
}

export function PayoutSettingsTab({
  editName,
  setEditName,
  editRail,
  setEditRail,
  editWallet,
  setEditWallet,
  solanaWallet,
  evmWallet,
  savingSettings,
  confirmDelete,
  setConfirmDelete,
  onSaveSettings,
  onDeleteConfirmed,
}: PayoutSettingsTabProps) {
  const [walletError, setWalletError] = useState("");

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!isValidPayoutWallet(editRail, editWallet)) {
      setWalletError(
        editRail === "ethereum-usdc"
          ? "Enter a valid Ethereum 0x wallet address (or leave blank)."
          : "Enter a valid Solana Base58 wallet address (or leave blank)."
      );
      return;
    }
    setWalletError("");
    onSaveSettings(e);
  }

  return (
    <section className="ftd-viz-card">
      <h3 className="ftd-viz-title" style={{ marginBottom: "0.25em" }}>
        Website &amp; USDC Payout Settings
      </h3>
      <p className="ftd-viz-sub" style={{ marginBottom: "1.2em" }}>
        Funds are stored in canonical Solana USDC vaults (
        <code>{truncateAddress(SOLANA_MAINNET_PROGRAMS.adminUnion.programId, 6, 4)}</code>) and routed
        to whichever network you choose below. Changes persist immediately to <code>ftdp-node</code>.
      </p>

      <form onSubmit={handleSubmit} style={{ maxWidth: 680 }}>
        <div style={{ marginBottom: "1em" }}>
          <label style={{ display: "block", fontWeight: 600, fontSize: "0.88rem", marginBottom: "0.3em" }}>
            Website Name
          </label>
          <input
            className="ftd-input"
            required
            value={editName}
            onChange={(e) => setEditName(e.target.value)}
            style={{ width: "100%" }}
          />
        </div>

        <div style={{ marginBottom: "1em" }}>
          <label style={{ display: "block", fontWeight: 600, fontSize: "0.88rem", marginBottom: "0.45em" }}>
            USDC Payout Network
          </label>
          <UsdcRailSelector
            value={editRail}
            currentWallet={editWallet}
            solanaWallet={solanaWallet}
            evmWallet={evmWallet}
            compact
            onChange={(nextRail, suggestedWallet) => {
              setEditRail(nextRail);
              setEditWallet(suggestedWallet ?? "");
              setWalletError("");
            }}
          />
        </div>

        <div style={{ marginBottom: "1.25em" }}>
          <div className="ftd-row ftd-between" style={{ marginBottom: "0.3em" }}>
            <label style={{ fontWeight: 600, fontSize: "0.88rem" }}>
              {editRail === "solana-usdc" ? "Solana USDC Wallet Address" : "Ethereum 0x USDC Wallet Address"}
            </label>
            {((editRail === "solana-usdc" && solanaWallet) ||
              (editRail === "ethereum-usdc" && evmWallet)) && (
              <button
                type="button"
                className="ftd-nav-link"
                style={{ fontSize: "0.78rem", padding: 0, color: "var(--ftd-accent)" }}
                onClick={() => {
                  setEditWallet(editRail === "solana-usdc" ? solanaWallet : evmWallet);
                  setWalletError("");
                }}
              >
                Use My Connected Wallet
              </button>
            )}
          </div>
          <input
            className="ftd-input mono"
            value={editWallet}
            onChange={(e) => {
              setEditWallet(e.target.value);
              if (walletError) setWalletError("");
            }}
            placeholder={editRail === "solana-usdc" ? "Solana Base58 address" : "0x... Ethereum address"}
            style={{ width: "100%" }}
          />
          {walletError && (
            <div className="ftd-alert-error" style={{ marginTop: "0.5em" }}>
              {walletError}
            </div>
          )}
        </div>

        <div className="ftd-row ftd-between" style={{ gap: "1em", paddingTop: "0.8em", borderTop: "1px solid #EFEAE0" }}>
          <button type="submit" disabled={savingSettings} className="ftd-btn ftd-btn-primary">
            {savingSettings ? "Saving..." : "Save Website & Payout Settings"}
          </button>

          {!confirmDelete ? (
            <button
              type="button"
              className="ftd-btn ftd-btn-outline ftd-btn-sm"
              style={{ borderColor: "#FCA5A5", color: "#B91C1C" }}
              onClick={() => setConfirmDelete(true)}
            >
              Remove Website
            </button>
          ) : (
            <div className="ftd-row" style={{ gap: "0.45em" }}>
              <button
                type="button"
                disabled={savingSettings}
                className="ftd-btn ftd-btn-sm"
                style={{ background: "#B91C1C", color: "#FFFFFF" }}
                onClick={onDeleteConfirmed}
              >
                Confirm Delete
              </button>
              <button
                type="button"
                className="ftd-btn ftd-btn-outline ftd-btn-sm"
                onClick={() => setConfirmDelete(false)}
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </form>
    </section>
  );
}
