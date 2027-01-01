# One-Click Integration Store Submission Checklist

FTDP now ships a **hosted multi-tenant integrations gateway** on `ftdp-node` so merchants no longer have to self-host Node servers or scripts. Below are the exact one-time steps required in each partner account to turn all 8 integrations into public 1-click Marketplace installs.

## Live Hosted Gateway Endpoints
- **Catalog:** `GET /v1/integrations/catalog`
- **Shopify OAuth Install Starter:** `GET /v1/integrations/shopify/install?shop=<store>.myshopify.com&deploymentId=<depId>`
- **Shopify Webhooks (HMAC-verified):** `POST /v1/integrations/shopify/webhooks/:deploymentId`
- **Shopify App Proxy (HMAC-verified):** `POST /v1/integrations/shopify/proxy/:deploymentId/opt-in`
- **WordPress 1-Click Pair:** `POST /v1/integrations/wordpress/pair-code` & `POST /v1/integrations/wordpress/exchange`
- **Managed Connections (AES-256-GCM at rest):** `GET/POST/DELETE /v1/integrations/deployments/:deploymentId/connections`
- **Managed Sync (`hubspot` | `klaviyo` | `mailchimp`):** `POST /v1/integrations/deployments/:deploymentId/sync/:provider`
- **TCPA/Consent Send-Gate Dispatch (`twilio` | `sendgrid`):** `POST /v1/integrations/deployments/:deploymentId/send-gate/:provider`
- **Zapier App Manifest:** `GET /v1/integrations/zapier/manifest.json`

## 1. Shopify App Store (Hosted — Zero Self-Hosting)
1. Create an app in **Shopify Partners** (`partners.shopify.com`) -> copy **Client ID** and **Client Secret**.
2. Set these Railway env vars on `ftdp-node`:
   - `SHOPIFY_CLIENT_ID=<client_id>`
   - `SHOPIFY_API_SECRET=<client_secret>`
3. Update `packages/ftdp-plugins/shopify/shopify.app.toml` with your `client_id` and run `shopify app deploy`.
4. Submit GDPR/compliance webhook URLs (`customers/data_request`, `customers/redact`, `shop/redact`) pointing to `/v1/integrations/shopify/webhooks/<deploymentId>` (or custom per-shop OAuth router after app review).

## 2. WordPress.org Plugin Directory
1. Submit `apps/portal/public/downloads/ftdp-wordpress-plugin.zip` (`v2.1.0`) at `wordpress.org/plugins/developers/add/`.
2. Ensure Plugin Check passes (no raw PII stored, nonce + `manage_options` enforced on every form/export, `esc_html` / `esc_url` on output).
3. Once approved, upload `trunk/` via WordPress.org SVN so merchants install in 1 click from **Plugins -> Add New**.

## 3. Zapier App Directory
1. Import `https://ftdp-node-production.up.railway.app/v1/integrations/zapier/manifest.json` (or `api.fairtradedata.org` once DNS is cut over) in **Zapier Developer Platform**.
2. Add screenshots & test account, then submit for public Zapier Directory listing.

## 4. HubSpot, Klaviyo, Mailchimp, SendGrid & Twilio
- **Already usable immediately via hosted FTDP gateway** — merchants paste their scoped API key once into `POST /v1/integrations/deployments/:deploymentId/connections` (encrypted via AES-256-GCM; never returned in API responses).
- For **public marketplace OAuth badges**, register apps in:
  - HubSpot Developer Account (`developers.hubspot.com`)
  - Klaviyo App Marketplace (`developers.klaviyo.com`)
  - Mailchimp Partner Portal (`mailchimp.com/developer`)
  - Twilio Partner Showcase / SendGrid Integrations (`twilio.com/en-us/partners`)
