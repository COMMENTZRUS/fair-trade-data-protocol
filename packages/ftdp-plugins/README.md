# FTDP Compliance Merchant Plugins (`v2.0.0`)

Installable, zero-dependency plugins turning **Fair Trade Data Protocol** into your **Post-SSL Data Transport Layer** (*"SSL locks the pipe; FTDP locks the permission"*).

## Direct Downloads (Hosted at `https://fairtradedata.org/downloads/...`)
- **WordPress + WooCommerce Plugin:** [`ftdp-wordpress-plugin.zip`](https://fairtradedata.org/downloads/ftdp-wordpress-plugin.zip) (`wordpress/ftdp-compliance/`)
- **Shopify App, Theme Extension & Web Pixel:** [`ftdp-shopify-app.zip`](https://fairtradedata.org/downloads/ftdp-shopify-app.zip) (`shopify/`)
- **CRM / ESP / SMS Connectors Bundle:** [`ftdp-marketing-connectors.zip`](https://fairtradedata.org/downloads/ftdp-marketing-connectors.zip) (`connectors/` + `zapier/`)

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
