# FTDP Compliance for Shopify (`v2.0.0`)

Full-featured **Post-SSL Consent & Smart Contact List** suite for Shopify stores — includes:

1. **Theme App Extension (`extensions/ftdp-consent-theme/`)**
   - `ftdp-consent-form.liquid` — Email + TCPA SMS opt-in form with quiet-hours timezone detection and instant receipt proof hash (routed through `/apps/ftdp-compliance/*` App Proxy so tokens never appear in HTML!).
   - `ftdp-opt-out-portal.liquid` — Self-service customer GDPR/CCPA/TCPA opt-out & erasure page block.
   - `ftdp-privacy-badge.liquid` — Calm *"Post-SSL Verified · 1-Click Revoke"* footer trust badge.
2. **Shopify Web Pixel Extension (`extensions/ftdp-web-pixel/`)**
   - Respects `customerPrivacy.analyticsProcessingAllowed` strictly before sending any zero-PII aggregate events (`page_viewed`, `search_submitted`, `checkout_completed`).
3. **Zero-Dependency Webhook & App Proxy Server (`app/server.mjs`)**
   - Verifies **`X-Shopify-Hmac-Sha256`** signatures and **App Proxy HMAC** signatures (`crypto.timingSafeEqual`).
   - Handles `customers/create`, `customers/update` (email & SMS marketing consent transitions), `orders/paid`, **`customers/redact`** (GDPR Art. 17 erasure + zero-PII FTDP revocation), `customers/data_request`, and `shop/redact`.
   - Zero raw emails or phone numbers ever transmitted to FTDP on revocation.

## Quick Start (Full App Deploy)
```bash
cp .env.example .env
npm test
npm start
# Or deploy extensions with Shopify CLI:
# shopify app deploy
```

## Quick Theme-Only Option
If you don't want to host a backend server yet, paste `ftdp-consent-checkout.liquid` into your Shopify theme section and route form submissions via your proxy or Zapier Catch Hook.
