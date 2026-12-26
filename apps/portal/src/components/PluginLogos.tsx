import React from "react";

export type CompliancePluginId =
  | "shopify"
  | "wordpress"
  | "hubspot"
  | "klaviyo"
  | "mailchimp"
  | "zapier"
  | "sendgrid"
  | "twilio";

interface LogoProps {
  id: CompliancePluginId;
  size?: number;
}

/**
 * Crisp inline SVG brand emblems for all 8 FTDP Compliance merchant plugins & connectors.
 * Zero external image dependencies so logos render instantly and reliably everywhere.
 */
export function PluginLogo({ id, size = 34 }: LogoProps) {
  switch (id) {
    case "shopify":
      return (
        <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true">
          <rect width="40" height="40" rx="10" fill="#95BF47" />
          <path
            d="M26.5 12.8c-.04-.2-.22-.3-.37-.31-.15-.01-3.1-.06-3.1-.06s-2.06-2.01-2.29-2.24c-.22-.23-.66-.16-.83-.11-.03.01-.43.13-1.15.35-.68-1.97-1.9-3.78-4.03-3.78h-.19C13.92 5.87 13.1 5.5 12.4 5.5c-5.26 0-7.77 6.57-8.56 9.91-2.04.63-3.5 1.08-3.68 1.14-1.14.36-1.18.39-1.33 1.47-.11.81-3.1 23.9-3.1 23.9"
            transform="translate(8 5) scale(0.76)"
            fill="none"
          />
          <path
            d="M11.6 15.2l1.6-1.9c.6-.7 1.7-1.1 2.7-.9l8.6 1.5c.9.2 1.5.9 1.6 1.8l1.6 12.3c.2 1.3-.8 2.5-2.1 2.6l-12 .9c-1.4.1-2.5-1-2.5-2.4V17.4c0-.8.2-1.6.5-2.2Z"
            fill="#5E8E3E"
          />
          <path
            d="M16.2 13.4v-1.2c0-2 1.6-3.6 3.6-3.6s3.6 1.6 3.6 3.6v1.2"
            fill="none"
            stroke="#ffffff"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
          <path
            d="M21.4 19.6c-.5-.3-1.2-.5-1.9-.5-1.3 0-2.1.6-2.1 1.6 0 1 .7 1.4 1.9 1.8 1.3.5 2 1.1 2 2.2 0 1.4-1.1 2.4-2.8 2.4-.9 0-1.9-.3-2.5-.7l.5-1.5c.5.3 1.3.6 2 .6.9 0 1.4-.4 1.4-1.1 0-.6-.4-1-1.6-1.5-1.4-.5-2.3-1.3-2.3-2.5 0-1.5 1.2-2.6 3.1-2.6.9 0 1.7.2 2.3.5l0 1.3Z"
            fill="#ffffff"
          />
        </svg>
      );

    case "wordpress":
      return (
        <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true">
          <rect width="40" height="40" rx="10" fill="#21759B" />
          <circle cx="20" cy="20" r="12.5" fill="none" stroke="#ffffff" strokeWidth="2.2" />
          <path
            d="M10.8 16.5l4.4 12.1 3.7-10.7-1.6-1.4h4.7l-1.5 1.4 3.6 10.6 2.5-7.4c.7-1.9 1-3.3 1-4.3 0-1.3-.4-2.2-.8-2.9"
            fill="none"
            stroke="#ffffff"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "hubspot":
      return (
        <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true">
          <rect width="40" height="40" rx="10" fill="#FF7A59" />
          <circle cx="22.5" cy="21" r="6" fill="none" stroke="#ffffff" strokeWidth="2.8" />
          <circle cx="22.5" cy="10.2" r="2.3" fill="#ffffff" />
          <circle cx="11.2" cy="16.2" r="2.1" fill="#ffffff" />
          <circle cx="29.8" cy="28.3" r="2.2" fill="#ffffff" />
          <line x1="22.5" y1="12.5" x2="22.5" y2="15" stroke="#ffffff" strokeWidth="2.4" strokeLinecap="round" />
          <line x1="13" y1="17.2" x2="17" y2="19.2" stroke="#ffffff" strokeWidth="2.4" strokeLinecap="round" />
          <line x1="26.7" y1="25.2" x2="28.4" y2="26.9" stroke="#ffffff" strokeWidth="2.4" strokeLinecap="round" />
        </svg>
      );

    case "klaviyo":
      return (
        <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true">
          <rect width="40" height="40" rx="10" fill="#111827" />
          <path d="M9 12h22l-6.2 8L31 28H9V12Z" fill="#B5F261" />
        </svg>
      );

    case "mailchimp":
      return (
        <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true">
          <rect width="40" height="40" rx="10" fill="#FFE01B" />
          <circle cx="20" cy="20" r="10.5" fill="none" stroke="#241C15" strokeWidth="2.4" />
          <circle cx="16.3" cy="17.5" r="1.7" fill="#241C15" />
          <circle cx="23.7" cy="17.5" r="1.7" fill="#241C15" />
          <path
            d="M15 22.8c1.4 2 3.1 2.9 5 2.9s3.6-.9 5-2.9"
            fill="none"
            stroke="#241C15"
            strokeWidth="2.3"
            strokeLinecap="round"
          />
          <path d="M12.5 14.5c2-4.2 10.6-5.2 14.5-1" fill="none" stroke="#241C15" strokeWidth="2.2" strokeLinecap="round" />
        </svg>
      );

    case "zapier":
      return (
        <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true">
          <rect width="40" height="40" rx="10" fill="#FF4F00" />
          <line x1="20" y1="9" x2="20" y2="31" stroke="#ffffff" strokeWidth="4.2" strokeLinecap="round" />
          <line x1="9" y1="20" x2="31" y2="20" stroke="#ffffff" strokeWidth="4.2" strokeLinecap="round" />
          <line x1="12.2" y1="12.2" x2="27.8" y2="27.8" stroke="#ffffff" strokeWidth="3.6" strokeLinecap="round" />
          <line x1="27.8" y1="12.2" x2="12.2" y2="27.8" stroke="#ffffff" strokeWidth="3.6" strokeLinecap="round" />
          <circle cx="20" cy="20" r="3.4" fill="#FF4F00" />
        </svg>
      );

    case "sendgrid":
      return (
        <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true">
          <rect width="40" height="40" rx="10" fill="#1A82E2" />
          <rect x="9" y="19" width="7" height="7" fill="#ffffff" />
          <rect x="16.5" y="11.5" width="7" height="7" fill="#99E1F4" />
          <rect x="24" y="11.5" width="7" height="7" fill="#ffffff" />
          <rect x="16.5" y="19" width="7" height="7" fill="#B6E6F7" />
          <rect x="24" y="19" width="7" height="7" fill="#ffffff" opacity="0.65" />
          <rect x="9" y="26.5" width="7" height="7" fill="#ffffff" opacity="0.7" />
          <rect x="16.5" y="26.5" width="7" height="7" fill="#ffffff" />
        </svg>
      );

    case "twilio":
      return (
        <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true">
          <rect width="40" height="40" rx="10" fill="#F22F46" />
          <circle cx="20" cy="20" r="11" fill="none" stroke="#ffffff" strokeWidth="2.8" />
          <circle cx="16.2" cy="16.2" r="2.6" fill="#ffffff" />
          <circle cx="23.8" cy="16.2" r="2.6" fill="#ffffff" />
          <circle cx="16.2" cy="23.8" r="2.6" fill="#ffffff" />
          <circle cx="23.8" cy="23.8" r="2.6" fill="#ffffff" />
        </svg>
      );
  }
}
