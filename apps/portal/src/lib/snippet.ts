import { AutoCaptureConfig, PlatformGuide, UsdcPayoutRail } from "./types";

export const SNIPPET_VERSION = "1.8.0";
export const EXTENSION_VERSION = "3.14.0";

export const DEFAULT_AUTO_CAPTURE: AutoCaptureConfig = {
  pageViews: true,
  clicks: true,
  scrollDepth: true,
  forms: true,
  cookies: true,
  ecommerce: true,
};

export function getSnippetHost(): string {
  if (typeof window !== "undefined") {
    const origin = window.location.origin;
    if (origin.startsWith("https://") && !/localhost|127\.0\.0\.1/i.test(origin)) {
      return origin;
    }
  }
  return "https://fairtradedata.org";
}

export interface SnippetOptions {
  nodeUrl: string;
  deploymentId: string;
  namespace: string;
  consentFlags: string;
  payoutRail: UsdcPayoutRail;
  payoutWallet?: string;
  siteName?: string;
  autoCapture?: AutoCaptureConfig;
  includeAllowedCookies?: boolean;
  includeCompliance?: boolean;
  compliance?: {
    plan?: string;
    policyVersion?: string;
    jurisdiction?: string;
    defaultListSlug?: string;
  };
}

export function buildSnippetCode(opts: SnippetOptions): string {
  const cleanNodeUrl = opts.nodeUrl.replace(/\/+$/, "");
  const snippetHost = getSnippetHost();
  const auto = opts.autoCapture || DEFAULT_AUTO_CAPTURE;
  const wallet = (opts.payoutWallet || "").trim();
  const safeDeploymentId = opts.deploymentId || "YOUR_DEPLOYMENT_ID";
  const safeNamespace = opts.namespace || "your-site.com";
  const headerComment = opts.siteName
    ? `<!-- Fair Trade Data Protocol v${SNIPPET_VERSION} — ${opts.siteName} (Free Compliance Suite + 100% USDC, Zero PII) -->`
    : `<!-- Fair Trade Data Protocol v${SNIPPET_VERSION} — Free Compliance Suite & Behavioral Stream (100% USDC) -->`;

  const walletLine =
    opts.payoutRail === "ethereum-usdc"
      ? `    payoutRail: "ethereum-usdc",\n    contributorWallet: ${JSON.stringify(wallet)},`
      : `    payoutRail: "solana-usdc",\n    contributorSolanaWallet: ${JSON.stringify(wallet)},`;

  const allowedCookiesLine = opts.includeAllowedCookies
    ? `,\n    allowedCookies: ["theme", "locale"] // Passwords, cards & logins shredded locally in browser; zero raw PII`
    : "";

  const includeCompliance = opts.includeCompliance !== false;
  const comp = opts.compliance || {};
  const complianceLine = includeCompliance
    ? `,\n    compliance: {\n      plan: ${JSON.stringify(comp.plan || "free-community")}, // DNS verify + snippet auto-enrolls Pay-As-You-Go (first 50,000 records free, then $0.01/record)\n      policyVersion: ${JSON.stringify(comp.policyVersion || "2026-04")},\n      jurisdiction: ${JSON.stringify(comp.jurisdiction || "AUTO")},\n      defaultListSlug: ${JSON.stringify(comp.defaultListSlug || "default-contacts")}\n    }`
    : "";

  return `${headerComment}
<script src="${snippetHost}/sdk/ftdp-snippet.js"></script>
<script>
  FTDP.init({
    endpoint: ${JSON.stringify(cleanNodeUrl)},
    deploymentId: ${JSON.stringify(safeDeploymentId)},
    namespace: ${JSON.stringify(safeNamespace)},
    consentFlags: ${JSON.stringify(opts.consentFlags || "11")}, // Anonymous browsing & privacy-safe ad cohorts (zero PII)
${walletLine}
    autoCapture: {
      pageViews: ${auto.pageViews},
      clicks: ${auto.clicks},
      scrollDepth: ${auto.scrollDepth},
      forms: ${auto.forms},
      cookies: ${auto.cookies},
      ecommerce: ${auto.ecommerce !== false}
    }${allowedCookiesLine}${complianceLine}
  });
</script>`;
}

export const PLATFORM_INSTALL_GUIDES: Record<
  PlatformGuide,
  { label: string; shortSummary: string; steps: string[] }
> = {
  shopify: {
    label: "Shopify",
    shortSummary:
      "Shopify Admin → Online Store → Themes → Edit code → layout/theme.liquid → paste right before </head>.",
    steps: [
      "In Shopify Admin, open Online Store → Themes → ⋯ → Edit code.",
      "Open layout/theme.liquid and paste the snippet right before </head>.",
      "Click Save — your site begins streaming anonymized signals automatically.",
    ],
  },
  wordpress: {
    label: "WordPress / WooCommerce",
    shortSummary:
      "WP Admin → WPCode → Header & Footer → paste into the Header box and click Save Changes.",
    steps: [
      "In WP Admin, open WPCode → Header & Footer (or your theme header settings).",
      "Paste the snippet into the Header box.",
      "Click Save Changes — zero PHP editing required.",
    ],
  },
  custom: {
    label: "Webflow / Wix / Custom HTML",
    shortSummary:
      "Paste directly inside your site's <head> tag (or index.html / _document.tsx) and deploy.",
    steps: [
      "Open your site's Custom Code → Head Code settings (or index.html / _document.tsx).",
      "Paste the snippet right before </head> and publish.",
    ],
  },
};
