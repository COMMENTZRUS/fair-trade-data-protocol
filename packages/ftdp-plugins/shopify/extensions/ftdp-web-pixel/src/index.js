/**
 * Shopify Web Pixel Extension — Zero-PII Behavioral Signal Bridge.
 * Strictly gated by Shopify's native `customerPrivacy.analyticsProcessingAllowed`.
 * Routes events through the merchant's Shopify App Proxy (`/apps/ftdp-compliance/pixel-signal`)
 * so deployment write tokens stay strictly server-side and never enter pixel settings.
 * NEVER emits emails, phone numbers, names, order IDs, addresses, or full query-string URLs.
 */
import { register } from "@shopify/web-pixels-extension";

function bucketAmount(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return "none";
  if (n < 50) return "lt_50";
  if (n < 150) return "50_149";
  if (n < 500) return "150_499";
  return "500_plus";
}

function resolveProxyTarget(settings, init) {
  const raw = String(settings?.proxyBase || settings?.endpoint || "/apps/ftdp-compliance").trim().replace(/\/+$/, "");
  if (!raw) return "";
  if (raw.startsWith("https://")) {
    return `${raw}/pixel-signal`;
  }
  const origin = String(init?.context?.document?.location?.origin || "").trim().replace(/\/+$/, "");
  if (origin.startsWith("https://") && raw.startsWith("/")) {
    return `${origin}${raw}/pixel-signal`;
  }
  return "";
}

register(({ analytics, init, settings }) => {
  const targetUrl = resolveProxyTarget(settings, init);
  const unionId = String(settings?.unionId || "ftdp-panorama-behavioral-ad-union").trim();
  let consentGranted = Boolean(init?.customerPrivacy?.analyticsProcessingAllowed);

  const emitZeroPii = (category, engagementBucket) => {
    if (!consentGranted || !targetUrl.startsWith("https://")) return;
    fetch(targetUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "omit",
      keepalive: true,
      body: JSON.stringify({
        unionId,
        publisherId: "shopify-store",
        category,
        engagementBucket,
        consentGranted: true,
        piiFields: 0,
      }),
    }).catch(() => {});
  };

  analytics.subscribe("visitorConsentCollected", (event) => {
    consentGranted = Boolean(event?.customerPrivacy?.analyticsProcessingAllowed);
  });

  analytics.subscribe("page_viewed", () => emitZeroPii("commerce_browse", "view"));
  analytics.subscribe("search_submitted", () => emitZeroPii("commerce_search", "search"));
  analytics.subscribe("checkout_completed", (event) => {
    const total = event?.data?.checkout?.totalPrice?.amount;
    emitZeroPii("commerce_checkout", bucketAmount(total));
  });
});
