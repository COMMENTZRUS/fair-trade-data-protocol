/**
 * Shopify Web Pixel Extension — Zero-PII Behavioral Signal Bridge.
 * Strictly gated by Shopify's native `customerPrivacy.analyticsProcessingAllowed`.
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

register(({ analytics, init, settings }) => {
  const endpoint = String(settings?.endpoint || "").replace(/\/+$/, "");
  const unionId = String(settings?.unionId || "ftdp-panorama-behavioral-ad-union").trim();
  let consentGranted = Boolean(init?.customerPrivacy?.analyticsProcessingAllowed);

  const emitZeroPii = (category, engagementBucket) => {
    if (!consentGranted || !endpoint.startsWith("https://")) return;
    fetch(`${endpoint}/v1/unions/${encodeURIComponent(unionId)}/signals`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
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
