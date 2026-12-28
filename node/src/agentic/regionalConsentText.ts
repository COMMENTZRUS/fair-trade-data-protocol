import crypto from "crypto";
import { scanForRawPii } from "./piiGuard";
import { scrubSensitiveText } from "./livingHistory";

export const REGIONAL_LEGAL_TEXT_VERSION = "2026-04-v1";

export type SupportedLegalJurisdiction = "GDPR" | "CCPA" | "TCPA" | "EU_AI_ACT" | "GLOBAL";

export interface RegionalLegalTemplate {
  jurisdiction: SupportedLegalJurisdiction;
  version: string;
  language: string;
  regionLabel: string;
  statutoryReferences: string[];
  optInText: string;
  optOutText: string;
  optInTextHash: string;
  optOutTextHash: string;
}

function sha256Prefixed(input: string): string {
  return `0x${crypto.createHash("sha256").update(input, "utf8").digest("hex")}`;
}

const RAW_TEMPLATES: Record<
  SupportedLegalJurisdiction,
  {
    regionLabel: string;
    statutoryReferences: string[];
    optInText: string;
    optOutText: string;
  }
> = {
  GDPR: {
    regionLabel: "European Union, EEA & UK (GDPR / UK GDPR)",
    statutoryReferences: [
      "GDPR Art. 6(1)(a) — Explicit Consent",
      "GDPR Art. 7 — Conditions for Consent & Withdrawal",
      "GDPR Art. 17 — Right to Erasure",
    ],
    optInText:
      "I freely give specific, informed, and unambiguous consent to process my contact and/or preference data solely for the selected purpose(s) listed on this form under the active privacy policy. I understand I may withdraw consent at any time without detriment via 1-click opt-out or Solana L1 Force-Revoke.",
    optOutText:
      "Your GDPR consent has been withdrawn effective immediately. Any encrypted contact record is scheduled for permanent cryptographic erasure (Art. 17), downstream sub-processors have been notified to suppress this hashed identifier, and only a zero-PII revocation proof tombstone is retained.",
  },
  CCPA: {
    regionLabel: "California & US State Privacy Laws (CCPA / CPRA)",
    statutoryReferences: [
      "Cal. Civ. Code § 1798.100 — Notice at Collection",
      "Cal. Civ. Code § 1798.105 — Right to Delete",
      "Cal. Civ. Code § 1798.120 — Right to Opt-Out of Sale/Sharing",
    ],
    optInText:
      "By checking this box, I affirmatively opt in to the collection and use of my information for the stated purpose(s). I acknowledge my CPRA rights to know, delete, correct, limit sensitive data use, and opt out of sale or sharing at any time without discrimination.",
    optOutText:
      "Your CCPA/CPRA opt-out and deletion request is recorded effective immediately. Encrypted contact details have been erased, your hashed identifier is placed on the Open-Loop Suppression list across connected tools, and a zero-PII timestamped proof receipt has been issued.",
  },
  TCPA: {
    regionLabel: "United States SMS & Voice (TCPA / FCC)",
    statutoryReferences: [
      "47 U.S.C. § 227 — Telephone Consumer Protection Act",
      "47 CFR § 64.1200 — Prior Express Written Consent",
      "FCC 8 AM–9 PM Local Quiet Hours & Reassigned Numbers",
    ],
    optInText:
      "By checking this box, I provide prior express written consent to receive automated marketing or transactional SMS/text messages or calls at the phone number provided. Consent is not a condition of purchase. Message and data rates may apply. Reply STOP to revoke or HELP for help. Marketing sends are restricted to 8:00 AM–9:00 PM recipient local time.",
    optOutText:
      "Your TCPA SMS/voice revocation (STOP / reassigned-number opt-out) is effective immediately. All automated marketing texts and calls to this hashed number are blocked across connected dialers and Twilio Send-Gates, and a zero-PII timestamped proof receipt has been recorded.",
  },
  EU_AI_ACT: {
    regionLabel: "EU AI Act Transparency & Training Lineage",
    statutoryReferences: [
      "Regulation (EU) 2024/1689 Art. 50 — Transparency Obligations",
      "Regulation (EU) 2024/1689 Art. 53 — Training Data Summary & Copyright",
      "GDPR Art. 21 — Right to Object to Automated Processing",
    ],
    optInText:
      "I explicitly authorize zero-PII, de-identified signals derived from my opted-in activity to be included in aggregated analytics or AI training lineage cohorts linked to a verifiable FTDP receipt root. No raw personal identifiers are disclosed to models or buyers, and I may exclude myself from all future training epochs at any time.",
    optOutText:
      "Your EU AI Act / automated-processing opt-out is effective immediately. Your hashed identifier is excluded from all future verifiable training lineage epochs and Groth16 zero-PII audit proofs, with a permanent revocation root recorded for regulatory inspection.",
  },
  GLOBAL: {
    regionLabel: "Global Universal Opt-In Standard",
    statutoryReferences: [
      "FTDP Fair Trade Data Consent Standard v1",
      "ISO/IEC 29184 — Online Privacy Notices & Consent",
      "OECD Privacy Guidelines — Purpose Specification",
    ],
    optInText:
      "I clearly opt in to the processing described on this form for the selected purpose(s) only, backed by a timestamped cryptographic consent receipt. I can view, verify, or revoke this permission at any time with zero personal data shared publicly.",
    optOutText:
      "Your opt-out and erasure request is recorded effective immediately. Connected platforms are instructed to suppress this hashed identifier, encrypted contact details are erased, and a zero-PII timestamped revocation receipt has been issued.",
  },
};

export function getRegionalLegalTemplate(jurisdiction: string): RegionalLegalTemplate {
  const key = String(jurisdiction || "GLOBAL").trim().toUpperCase();
  const canon: SupportedLegalJurisdiction =
    key === "GDPR" || key === "CCPA" || key === "TCPA" || key === "EU_AI_ACT" || key === "GLOBAL"
      ? key
      : "GLOBAL";
  const base = RAW_TEMPLATES[canon];
  return {
    jurisdiction: canon,
    version: REGIONAL_LEGAL_TEXT_VERSION,
    language: "en",
    regionLabel: base.regionLabel,
    statutoryReferences: base.statutoryReferences,
    optInText: base.optInText,
    optOutText: base.optOutText,
    optInTextHash: sha256Prefixed(`ftdp:legal-text:opt-in|${REGIONAL_LEGAL_TEXT_VERSION}|${canon}|${base.optInText}`),
    optOutTextHash: sha256Prefixed(`ftdp:legal-text:opt-out|${REGIONAL_LEGAL_TEXT_VERSION}|${canon}|${base.optOutText}`),
  };
}

export function listAllRegionalLegalTemplates(): RegionalLegalTemplate[] {
  return (["GDPR", "CCPA", "TCPA", "EU_AI_ACT", "GLOBAL"] as const).map(getRegionalLegalTemplate);
}

const EEA_UK_COUNTRIES = new Set([
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU",
  "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES",
  "SE", "IS", "LI", "NO", "GB", "UK", "CH",
]);

function readHeader(headers: Record<string, string | string[] | undefined> | undefined, key: string): string {
  if (!headers) return "";
  const lower = key.toLowerCase();
  const v = Object.hasOwn(headers, key) ? headers[key] : Object.hasOwn(headers, lower) ? headers[lower] : undefined;
  if (typeof v === "string") return v.trim();
  if (Array.isArray(v) && typeof v[0] === "string") return v[0].trim();
  return "";
}

/**
 * Automatically detects visitor privacy jurisdiction from CDN edge headers (Cloudflare, Vercel, CloudFront).
 * Note: CDN geo headers are treated as an unverified UX hint only (not a security/compliance trust boundary).
 * Falls back cleanly to GLOBAL if no geo header is present.
 */
export function detectJurisdictionFromHeaders(params: {
  headers?: Record<string, string | string[] | undefined>;
  channel?: string;
  purposes?: string[];
}): { jurisdiction: SupportedLegalJurisdiction; country: string; region: string; source: "cdn_header" | "channel_default" | "default" } {
  const { headers, channel = "", purposes = [] } = params;
  const country = (
    readHeader(headers, "cf-ipcountry") ||
    readHeader(headers, "x-vercel-ip-country") ||
    readHeader(headers, "cloudfront-viewer-country") ||
    readHeader(headers, "x-geo-country") ||
    ""
  ).toUpperCase();
  const region = (
    readHeader(headers, "x-vercel-ip-country-region") ||
    readHeader(headers, "cf-region-code") ||
    readHeader(headers, "x-geo-region") ||
    ""
  ).toUpperCase();

  const isSmsOrVoice =
    channel === "sms" ||
    channel === "voice" ||
    purposes.includes("marketing_sms") ||
    purposes.includes("transactional_sms") ||
    purposes.includes("voice_call");

  if (country === "US" && isSmsOrVoice) {
    return { jurisdiction: "TCPA", country, region, source: "cdn_header" };
  }
  if (country && EEA_UK_COUNTRIES.has(country)) {
    return {
      jurisdiction: purposes.includes("ai_training") ? "EU_AI_ACT" : "GDPR",
      country,
      region,
      source: "cdn_header",
    };
  }
  if (country === "US" && region === "CA") {
    return { jurisdiction: "CCPA", country, region, source: "cdn_header" };
  }
  if (isSmsOrVoice) {
    return { jurisdiction: "TCPA", country, region, source: "channel_default" };
  }
  return { jurisdiction: "GLOBAL", country, region, source: country ? "cdn_header" : "default" };
}

/**
 * Resolves exact legal disclosure text & SHA-256 hashes for an opt-in or opt-out timestamped record.
 * Rejects accidental raw PII pasted into custom wording.
 */
export function resolveConsentDisclosure(params: {
  explicitJurisdiction?: string;
  headers?: Record<string, string | string[] | undefined>;
  channel?: string;
  purposes?: string[];
  customOptInText?: string;
  customOptOutText?: string;
  customTextVersion?: string;
}):
  | {
      ok: true;
      jurisdiction: SupportedLegalJurisdiction;
      regionSource: "explicit" | "cdn_header" | "channel_default" | "default";
      detectedCountry: string;
      detectedRegion: string;
      version: string;
      language: string;
      statutoryReferences: string[];
      optInText: string;
      optInTextHash: string;
      optOutText: string;
      optOutTextHash: string;
    }
  | { ok: false; status: number; error: string } {
  const rawJur = String(params.explicitJurisdiction || "").trim().toUpperCase();
  const isAuto = !rawJur || rawJur === "AUTO";
  let jurisdiction: SupportedLegalJurisdiction;
  let regionSource: "explicit" | "cdn_header" | "channel_default" | "default";
  let detectedCountry = "";
  let detectedRegion = "";

  if (!isAuto) {
    if (
      rawJur === "GDPR" ||
      rawJur === "CCPA" ||
      rawJur === "TCPA" ||
      rawJur === "EU_AI_ACT" ||
      rawJur === "GLOBAL"
    ) {
      jurisdiction = rawJur;
      regionSource = "explicit";
    } else {
      return {
        ok: false,
        status: 400,
        error: "Unsupported jurisdiction. Expected one of: GDPR, CCPA, TCPA, EU_AI_ACT, GLOBAL, AUTO",
      };
    }
  } else {
    const detected = detectJurisdictionFromHeaders({
      headers: params.headers,
      channel: params.channel,
      purposes: params.purposes,
    });
    jurisdiction = detected.jurisdiction;
    regionSource = detected.source;
    detectedCountry = detected.country;
    detectedRegion = detected.region;
  }

  const tpl = getRegionalLegalTemplate(jurisdiction);
  const version =
    params.customTextVersion && params.customTextVersion.trim()
      ? scrubSensitiveText(params.customTextVersion.trim(), 32)
      : tpl.version;

  let optInText = tpl.optInText;
  if (typeof params.customOptInText === "string" && params.customOptInText.trim()) {
    const piiHit = scanForRawPii({ label: params.customOptInText }, "consentTextSnapshot");
    if (piiHit) {
      return { ok: false, status: 400, error: `pii_forbidden: ${piiHit.reason} in consentTextSnapshot` };
    }
    optInText = scrubSensitiveText(params.customOptInText.trim(), 800);
  }

  let optOutText = tpl.optOutText;
  if (typeof params.customOptOutText === "string" && params.customOptOutText.trim()) {
    const piiHit = scanForRawPii({ label: params.customOptOutText }, "revocationTextSnapshot");
    if (piiHit) {
      return { ok: false, status: 400, error: `pii_forbidden: ${piiHit.reason} in revocationTextSnapshot` };
    }
    optOutText = scrubSensitiveText(params.customOptOutText.trim(), 800);
  }

  return {
    ok: true,
    jurisdiction,
    regionSource,
    detectedCountry,
    detectedRegion,
    version,
    language: tpl.language,
    statutoryReferences: tpl.statutoryReferences,
    optInText,
    optInTextHash: sha256Prefixed(`ftdp:legal-text:opt-in|${version}|${jurisdiction}|${optInText}`),
    optOutText,
    optOutTextHash: sha256Prefixed(`ftdp:legal-text:opt-out|${version}|${jurisdiction}|${optOutText}`),
  };
}
