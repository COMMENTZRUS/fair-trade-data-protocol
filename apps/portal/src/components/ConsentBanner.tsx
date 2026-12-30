import React, { useEffect, useState } from "react";

const STORAGE_KEY = "ftdp_consent_choice";

interface FtdpWindow extends Window {
  FTDP?: {
    setConsent?: (flagsBitmask: string) => unknown;
  };
}

function isGpcEnabled(): boolean {
  if (typeof navigator === "undefined") return false;
  return Boolean((navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl === true);
}

function readSavedChoice(): string {
  try {
    return window.localStorage.getItem(STORAGE_KEY) || "";
  } catch {
    return "";
  }
}

function writeSavedChoice(choice: "accepted" | "declined"): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, choice);
  } catch {
    // Ignore storage errors (private browsing / restricted storage)
  }
}

export function ConsentBanner({ onOpenPrivacy }: { onOpenPrivacy: () => void }) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const ftdpWin = window as FtdpWindow;
    if (isGpcEnabled()) {
      ftdpWin.FTDP?.setConsent?.("0");
      setVisible(false);
      return;
    }
    const saved = readSavedChoice();
    if (saved === "accepted") {
      ftdpWin.FTDP?.setConsent?.("11");
      setVisible(false);
      return;
    }
    if (saved === "declined") {
      ftdpWin.FTDP?.setConsent?.("0");
      setVisible(false);
      return;
    }
    setVisible(true);
  }, []);

  if (!visible) return null;

  const handleAccept = () => {
    if (isGpcEnabled()) {
      (window as FtdpWindow).FTDP?.setConsent?.("0");
      setVisible(false);
      return;
    }
    writeSavedChoice("accepted");
    (window as FtdpWindow).FTDP?.setConsent?.("11");
    setVisible(false);
  };

  const handleDecline = () => {
    writeSavedChoice("declined");
    (window as FtdpWindow).FTDP?.setConsent?.("0");
    setVisible(false);
  };

  return (
    <aside
      role="dialog"
      aria-live="polite"
      aria-label="Zero-PII telemetry consent"
      className="ftd-consent-banner"
    >
      <div className="ftd-consent-banner-copy">
        <strong>Help grow open, zero-PII Data Unions</strong>
        <p>
          Allow anonymous page-view and interaction signals (no emails, IPs, names, or passwords)
          to be counted in FTDP Data Unions. We always honor Global Privacy Control (GPC).{" "}
          <button
            type="button"
            className="ftd-consent-link"
            onClick={onOpenPrivacy}
          >
            Privacy Policy
          </button>
        </p>
      </div>
      <div className="ftd-consent-banner-actions">
        <button
          type="button"
          className="ftd-btn ftd-btn-primary ftd-btn-sm"
          onClick={handleAccept}
        >
          Accept Zero-PII
        </button>
        <button
          type="button"
          className="ftd-btn ftd-btn-dark-outline ftd-btn-sm"
          onClick={handleDecline}
        >
          Decline
        </button>
      </div>
    </aside>
  );
}
