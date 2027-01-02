=== FTDP Compliance — Smart Contact Lists & Consent Proofs ===
Contributors: fairtradedata
Tags: gdpr, ccpa, tcpa, consent, woocommerce, hubspot, klaviyo, mailchimp, zapier
Requires at least: 6.0
Tested up to: 7.2
Requires PHP: 7.4
Stable tag: 2.1.1
License: MIT

Capture timestamped consent receipts, enforce SMS quiet hours, export audit records, and manage privacy opt-outs for WordPress and WooCommerce.

== Installation ==
1. Download `ftdp-wordpress-plugin.zip` from https://fairtradedata.org/compliance
2. In WordPress Admin go to **Plugins -> Add New -> Upload Plugin** and upload the ZIP.
3. Click **Activate**, then visit **Settings -> FTDP Compliance**.
4. Enter your FTDP Deployment ID, Write Token, and optional Scoped Agent Key (`ftdp_agt_...`).
5. Add `[ftdp_consent_form]`, `[ftdp_opt_out_form]`, `[ftdp_privacy_badge]`, or enable WooCommerce checkout checkboxes.

== Features ==
* Server-side secret isolation (write token never exposed in frontend HTML)
* WooCommerce Email + TCPA SMS checkout checkboxes & order proof hash metadata
* Contact Form 7 & WPForms auto-capture hooks
* Native WordPress Personal Data Eraser hook (`Tools -> Erase Personal Data`)
* HMAC-SHA256 verified webhook endpoint (`/wp-json/ftdp/v1/webhook`)
* Hourly WP-Cron Open-Loop Suppression sync
* 1-click HubSpot, Klaviyo, Mailchimp, Zapier, CSV & Suppression downloads from WP Admin

* Live TCPA Send-Gate tab & 1-click zero-PII audit evidence CSV export in WP Admin
* `FTDP_Compliance_Client::can_send_now()` fail-closed PHP helper for SMS/email hooks

== External services ==
This plugin connects to external services only as configured by the site administrator:

* **Fair Trade Data Protocol (FTDP) Node API** (user-configured endpoint, default `https://ftdp-node-production.up.railway.app`): Records consent receipts and revocations, performs pre-send TCPA Send-Gate checks, exports Smart Contact Lists, verifies public proof hashes, and optionally sends zero-PII WooCommerce restock/price-drop alerts and post-purchase suppression hashes. Terms and privacy: https://fairtradedata.org/legal
* **Cloudflare Turnstile** (`https://challenges.cloudflare.com/turnstile/v0/api.js` and `https://challenges.cloudflare.com/turnstile/v0/siteverify`): Optional spam protection for public shortcode forms. Loaded **only** when the administrator explicitly configures a Turnstile Site Key and Secret. Cloudflare Privacy Policy: https://www.cloudflare.com/privacypolicy/

== Changelog ==
= 2.1.1 =
* Bundled `ftdp-snippet.js` locally inside `assets/` and removed remote `<script>` tag rewriting.
* Replaced `fopen`/`fputcsv`/`fclose` CSV streaming with pure PHP RFC-4180 formula-safe CSV generation and added `X-Content-Type-Options: nosniff`.
* Replaced `parse_url()` fallback with `wp_parse_url()` directly.
* Updated `Tested up to: 7.2`, rewrote short description in plain English, aligned `Text Domain` with plugin slug, and documented external services in `readme.txt`.

= 2.1.0 =
* Added dedicated TCPA Send-Gate tab (live email/phone + timezone pre-send check with ALLOW/BLOCK decision & proof verify link).
* Added formula-safe zero-PII Audit Evidence CSV export (`admin-post.php?action=ftdp_export_audit_csv`).
* Added `FTDP_Compliance_Client::can_send_now()` fail-closed helper for custom WooCommerce SMS/email dispatchers.
* Updated plugin links from `/#compliance` to `/compliance`.

= 2.0.0 =
* Full multi-file plugin with WooCommerce, CF7, WPForms, Gutenberg block, webhooks, WP-Cron suppression, and zero-PII proof log table.
