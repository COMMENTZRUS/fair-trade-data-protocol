import React from "react";
import { computeFlagMask, STANDARD_CONSENT_FLAGS } from "../../lib/constants";

interface ConsentRulesTabProps {
  activeBits: number[];
  setActiveBits: React.Dispatch<React.SetStateAction<number[]>>;
  savingFlags: boolean;
  onSaveFlags: () => void;
}

export function ConsentRulesTab({
  activeBits,
  setActiveBits,
  savingFlags,
  onSaveFlags,
}: ConsentRulesTabProps) {
  const activeMask = computeFlagMask(activeBits);

  return (
    <section className="ftd-viz-card">
      <div className="ftd-row ftd-between" style={{ marginBottom: "1em" }}>
        <div>
          <h3 className="ftd-viz-title">Active Consent Flags &amp; Privacy Firewall Rules</h3>
          <div className="ftd-viz-sub">
            Persisted directly to <code>ftdp-node</code> (<code>PUT /api/v1/deployments/:id/flags</code>).
            Passwords, credit cards, and auth cookies are always hard-blocked in the browser.
          </div>
        </div>
        <span className="ftd-badge live">Bitmask = {activeMask}</span>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: "0.65em", marginBottom: "1.25em" }}>
        {STANDARD_CONSENT_FLAGS.map((flag) => {
          const checked = activeBits.includes(flag.bit);
          return (
            <label
              key={flag.bit}
              className="ftd-sub-box"
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: "1em",
                background: checked ? "#FFFDF7" : "#FAF7F0",
                borderColor: checked ? "#E49C30" : "var(--ftd-border-light)",
                cursor: "pointer",
              }}
            >
              <div>
                <strong style={{ color: "var(--ftd-heading-light)", fontSize: "0.94rem" }}>
                  Bit {flag.bit}: {flag.name}
                </strong>
                <div style={{ fontSize: "0.82rem", color: "var(--ftd-text-light-muted)" }}>
                  {flag.description}
                </div>
              </div>
              <input
                type="checkbox"
                checked={checked}
                onChange={(e) => {
                  setActiveBits((prev) =>
                    e.target.checked
                      ? Array.from(new Set([...prev, flag.bit])).sort((a, b) => a - b)
                      : prev.filter((b) => b !== flag.bit)
                  );
                }}
                style={{ width: 20, height: 20, accentColor: "#E49C30" }}
              />
            </label>
          );
        })}
      </div>

      <button type="button" disabled={savingFlags} className="ftd-btn ftd-btn-primary" onClick={onSaveFlags}>
        {savingFlags ? "Saving Rules..." : "Save Consent & Privacy Rules"}
      </button>
    </section>
  );
}
