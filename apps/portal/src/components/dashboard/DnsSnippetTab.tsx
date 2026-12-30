import React, { useState } from "react";
import { Deployment, DomainRecord, UsdcPayoutRail } from "../../lib/types";
import { normalizeDomainInput } from "../../lib/format";
import { SnippetBlock } from "../SnippetBlock";

interface DnsSnippetTabProps {
  currentDep: Deployment;
  domains: DomainRecord[];
  payoutRail: UsdcPayoutRail;
  snippetCode: string;
  dnsBusy: boolean;
  onAddDomain: (domain: string) => Promise<void>;
  onVerifyDomain: (domain: string) => Promise<void>;
  onCopy: (label: string, text: string) => void;
}

export function DnsSnippetTab({
  currentDep,
  domains,
  payoutRail,
  snippetCode,
  dnsBusy,
  onAddDomain,
  onVerifyDomain,
  onCopy,
}: DnsSnippetTabProps) {
  const [newDomainInput, setNewDomainInput] = useState("");
  const [domainError, setDomainError] = useState("");

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = normalizeDomainInput(newDomainInput);
    if (!cleaned) {
      setDomainError("Enter a valid domain name (e.g. yourstore.com).");
      return;
    }
    setDomainError("");
    await onAddDomain(cleaned);
    setNewDomainInput("");
  }

  return (
    <section className="ftd-grid-2" style={{ gap: "1.25em" }}>
      <div className="ftd-viz-card">
        <h3 className="ftd-viz-title" style={{ marginBottom: "0.25em" }}>
          DNS Domain Ownership &amp; CORS Lock
        </h3>
        <p className="ftd-viz-sub" style={{ marginBottom: "1em" }}>
          Add and verify domains for <strong>{currentDep.name}</strong>. Verified HTTPS origins
          automatically unlock browser streaming CORS.
        </p>

        <form onSubmit={handleSubmit} className="ftd-row" style={{ marginBottom: domainError ? "0.45em" : "1.1em", gap: "0.5em" }}>
          <input
            className="ftd-input"
            value={newDomainInput}
            onChange={(e) => {
              setNewDomainInput(e.target.value);
              if (domainError) setDomainError("");
            }}
            placeholder="e.g. yourstore.com"
            style={{ flex: 1 }}
          />
          <button type="submit" disabled={dnsBusy} className="ftd-btn ftd-btn-primary ftd-btn-sm">
            {dnsBusy ? "Adding..." : "+ Add Domain"}
          </button>
        </form>
        {domainError && (
          <div className="ftd-alert-error" style={{ marginBottom: "0.9em" }}>
            {domainError}
          </div>
        )}

        {domains.length === 0 ? (
          <div className="ftd-sub-box" style={{ background: "#FAF7F0", fontSize: "0.88rem", color: "var(--ftd-text-light-muted)" }}>
            No domains linked yet. Enter your domain above to generate your <code>_ftdp-verify</code> DNS TXT record.
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "0.85em" }}>
            {domains.map((dom) => (
              <div key={dom.domain} className="ftd-sub-box" style={{ background: "#FAF7F0" }}>
                <div className="ftd-row ftd-between" style={{ marginBottom: "0.5em" }}>
                  <strong style={{ color: "var(--ftd-heading-light)", fontSize: "0.96rem" }}>
                    {dom.domain}
                  </strong>
                  <span className={`ftd-badge ${dom.verified ? "live" : ""}`}>
                    {dom.verified ? "Verified ✓" : "Pending DNS TXT"}
                  </span>
                </div>
                <div className="mono" style={{ fontSize: "0.76rem", wordBreak: "break-all", marginBottom: "0.6em" }}>
                  <div>
                    <strong>Type:</strong> TXT · <strong>Host:</strong> _ftdp-verify ({dom.txtHost})
                  </div>
                  <div style={{ marginTop: "0.25em" }}>
                    <strong>Value:</strong> {dom.txtValue}
                  </div>
                  <div style={{ marginTop: "0.35em" }}>
                    <strong>Or HTML &lt;head&gt; Meta:</strong>{" "}
                    {`<meta name="ftdp-verify" content="${dom.txtValue}">`}
                  </div>
                </div>
                <div className="ftd-row" style={{ gap: "0.45em", flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="ftd-btn ftd-btn-outline ftd-btn-sm"
                    onClick={() => onCopy("DNS Host", "_ftdp-verify")}
                  >
                    Copy Host
                  </button>
                  <button
                    type="button"
                    className="ftd-btn ftd-btn-outline ftd-btn-sm"
                    onClick={() => onCopy("DNS TXT Value", dom.txtValue)}
                  >
                    Copy Value
                  </button>
                  <button
                    type="button"
                    className="ftd-btn ftd-btn-outline ftd-btn-sm"
                    onClick={() =>
                      onCopy(
                        "HTML Meta Tag",
                        `<meta name="ftdp-verify" content="${dom.txtValue}">`
                      )
                    }
                  >
                    Copy Meta Tag
                  </button>
                  {!dom.verified && (
                    <button
                      type="button"
                      disabled={dnsBusy}
                      className="ftd-btn ftd-btn-primary ftd-btn-sm"
                      onClick={() => void onVerifyDomain(dom.domain)}
                    >
                      {dnsBusy ? "Checking..." : "Verify Now (DNS or Meta)"}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="ftd-viz-card">
        <h3 className="ftd-viz-title" style={{ marginBottom: "0.2em" }}>
          Installable Website Code Snippet
        </h3>
        <div className="ftd-viz-sub">
          Pre-configured for {currentDep.name} ({payoutRail})
        </div>

        <SnippetBlock
          code={snippetCode}
          copyLabel="FTDP Snippet"
          title="Ready-to-Paste <head> Tag"
          showPlatformGuides
          detailedGuides={false}
          onCopy={onCopy}
        />
      </div>
    </section>
  );
}
