# FTDP Compliance for Shopify (`v2.1.0`)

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

### Revocation Confirmation Callback & Secret
- **`FTDP_REVOKE_TOKEN_SECRET`** — Recommended dedicated HMAC secret for signing one-time `/proxy/revoke` confirmation tokens (if omitted, `server.mjs` falls back to `SHOPIFY_API_SECRET`).
- **`onRevokeConfirmationRequested`** — When embedding `createShopifyComplianceServer(config)`, pass an async `onRevokeConfirmationRequested({ channel, destination, subjectHash, confirmToken, jurisdiction })` callback that emails/SMSes the one-time confirmation link to the customer. When unset (including standalone `npm start`), `POST /proxy/revoke` without a `confirmToken` fails closed with HTTP `503` instead of claiming a link was sent.

## Pre-Send TCPA Gate (No Enumeration Oracle)
- **Server endpoint (`POST /admin/tcpa-check`)**: Merchant-only (strictly gated by `X-FTDP-Admin-Token` matching `FTDP_ADMIN_TOKEN`; returns `503` when unset and never exposed on public `/proxy/*`). Accepts `{ phones?, emails?, purpose?, mode?, quietHoursTimezone? }`, hashes contacts locally, and forwards only SHA-256 hashes to `/v1/compliance/check`.
- **Zero-server CLI (`scripts/check-tcpa.mjs`)**: Run directly before blasting Twilio/Klaviyo without hosting a server:
  ```bash
  FTDP_DEPLOYMENT_ID=dep_... FTDP_WRITE_TOKEN=wt_... \
    node scripts/check-tcpa.mjs --purpose marketing_sms --tz America/New_York --phone +14155550100
  ```

## Quick Theme-Only Option
If you don't want to host a backend server yet, paste `ftdp-consent-checkout.liquid` into your Shopify theme section and route form submissions via your proxy or Zapier Catch Hook.
