# FTDP Compliance Merchant Plugins (`v2.1.0`)

Installable, zero-dependency plugins turning **Fair Trade Data Protocol** into your **Post-SSL Data Transport Layer** (*"SSL locks the pipe; FTDP locks the permission"*).

## Direct Downloads (Hosted at `https://fairtradedata.org/downloads/...`)
- **WordPress + WooCommerce Plugin:** [`ftdp-wordpress-plugin.zip`](https://fairtradedata.org/downloads/ftdp-wordpress-plugin.zip) (`wordpress/ftdp-compliance/`)
- **Shopify App, Theme Extension & Web Pixel:** [`ftdp-shopify-app.zip`](https://fairtradedata.org/downloads/ftdp-shopify-app.zip) (`shopify/`)
- **HubSpot Standalone Connector:** [`ftdp-hubspot-connector.zip`](https://fairtradedata.org/downloads/ftdp-hubspot-connector.zip) (`connectors/hubspot/` + `ftdp-http.mjs`)
- **Klaviyo Standalone Connector:** [`ftdp-klaviyo-connector.zip`](https://fairtradedata.org/downloads/ftdp-klaviyo-connector.zip) (`connectors/klaviyo/` + `ftdp-http.mjs`)
- **Mailchimp Standalone Connector:** [`ftdp-mailchimp-connector.zip`](https://fairtradedata.org/downloads/ftdp-mailchimp-connector.zip) (`connectors/mailchimp/` + `ftdp-http.mjs`)
- **SendGrid Standalone Connector:** [`ftdp-sendgrid-connector.zip`](https://fairtradedata.org/downloads/ftdp-sendgrid-connector.zip) (`connectors/sendgrid/` + `ftdp-http.mjs`)
- **Twilio Standalone Connector:** [`ftdp-twilio-connector.zip`](https://fairtradedata.org/downloads/ftdp-twilio-connector.zip) (`connectors/twilio/` + `ftdp-http.mjs`)
- **Zapier Blueprint Recipes:** [`ftdp-zapier-blueprint.zip`](https://fairtradedata.org/downloads/ftdp-zapier-blueprint.zip) (`zapier/`)
- **CRM / ESP / SMS Connectors Bundle (all 6):** [`ftdp-marketing-connectors.zip`](https://fairtradedata.org/downloads/ftdp-marketing-connectors.zip) (`connectors/` + `zapier/`)

| Integration | Mode | Source Path |
| --- | --- | --- |
| **Shopify** | Theme App Extension + Web Pixel + App Proxy + GDPR Webhooks | [`shopify/`](./shopify/README.md) |
| **WordPress** | WooCommerce + CF7 + WPForms + Gutenberg + WP Eraser + Cron | [`wordpress/ftdp-compliance/`](./wordpress/ftdp-compliance/readme.txt) |
| **HubSpot** | Closed-Loop Whitelist + Custom Properties + Batch Upsert | [`connectors/hubspot/ftdp-hubspot-sync.mjs`](./connectors/hubspot/ftdp-hubspot-sync.mjs) |
| **Klaviyo** | Closed-Loop Whitelist (Email + TCPA SMS Bulk Import) | [`connectors/klaviyo/ftdp-klaviyo-sync.mjs`](./connectors/klaviyo/ftdp-klaviyo-sync.mjs) |
| **Mailchimp** | Closed-Loop Whitelist + Merge Fields + Tags | [`connectors/mailchimp/ftdp-mailchimp-sync.mjs`](./connectors/mailchimp/ftdp-mailchimp-sync.mjs) |
| **Zapier** | Catch Hook + Hourly Pull + Pre-Send Gate Blueprint | [`zapier/zapier-smart-list-recipe.json`](./zapier/zapier-smart-list-recipe.json) |
| **SendGrid** | Open-Loop Blacklist + `X-FTDP-Consent-Proof` Header | [`connectors/sendgrid/ftdp-sendgrid-gate.mjs`](./connectors/sendgrid/ftdp-sendgrid-gate.mjs) |
| **Twilio** | TCPA SMS & Voice Send-Gate (8 AM–9 PM local) | [`connectors/twilio/ftdp-twilio-gate.mjs`](./connectors/twilio/ftdp-twilio-gate.mjs) |

## Rebuild All Plugin ZIPs
```bash
node packages/ftdp-plugins/scripts/build-plugin-zips.mjs
```
