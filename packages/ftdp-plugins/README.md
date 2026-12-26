# FTDP Compliance Plugins & Smart Contact Lists (`v1.6.0`)

Turnkey templates for turning **Fair Trade Data Protocol** into your **Post-SSL Data Transport Layer** ("SSL protects the form *in transit*; FTDP governs *after* the form").

| Integration | Mode | Primary Endpoint / File |
| --- | --- | --- |
| **HubSpot** | Closed-Loop Whitelist + Instant Suppression | `GET /v1/compliance/deployments/:id/smart-contacts?format=hubspot` |
| **Klaviyo** | Closed-Loop Whitelist (Email + SMS) | `GET /v1/compliance/deployments/:id/smart-contacts?format=klaviyo` |
| **Mailchimp** | Closed-Loop Whitelist | `GET /v1/compliance/deployments/:id/smart-contacts?format=mailchimp` |
| **Zapier** | Catch Hook + Hourly Pull + Pre-Send Gate | [`zapier/zapier-smart-list-recipe.json`](./zapier/zapier-smart-list-recipe.json) |
| **SendGrid** | Open-Loop Blacklist + Send-Gate | `POST /v1/compliance/check` (`mode: "blacklist"`) |
| **Twilio** | TCPA SMS & Voice Send-Gate (8 AM–9 PM local) | `POST /v1/compliance/check` (`purpose: "marketing_sms"`) |
| **Shopify** | Checkout / Footer Consent Receipt Block | [`shopify/ftdp-consent-checkout.liquid`](./shopify/ftdp-consent-checkout.liquid) |
| **WordPress** | Server-Proxy Settings + `[ftdp_consent_form]` | [`wordpress/ftdp-compliance-plugin.php`](./wordpress/ftdp-compliance-plugin.php) |

## Quick Webhook Events (HMAC-SHA256 Signed)
Subscribe via `POST /v1/webhooks` to keep every CRM/ESP synced automatically with **zero raw emails or phone numbers** in webhook payloads:
- `compliance.opt_in_recorded` — includes `subjectHash`, `consentProofHash`, `channel`, `purposes`, `jurisdiction`, `verifyUrl`.
- `compliance.revoked` — includes `subjectHash`, `revocationProofHash`, `action: "suppress_and_erase"`.
- `compliance.blind_campaign_sent` — includes `campaignId`, `recipientCount`, `deliveredViaRelay`, `emailsExposedToSender: 0`.
