# Living History App (`v3.1.3`) — Fair Trade Data Protocol Browser Extension (MIT)

Your private, searchable **Living History** inside Chrome, Brave, and Firefox — with built-in AI memory chat, zero-keystroke Privacy Shield, and a 1-click Fair Trade Light Verification Node.

## Core Guarantees
- **Local-First Memory:** Non-sensitive browsing sessions are organized right on your device (`storage.local`). Export or clear all sessions anytime.
- **Strict Privacy Shield:** Banking, medical/healthcare, webmail, auth/login/checkout routes (including SPA hash routes), crypto wallets/exchanges, government sites, localhost/intranet hosts, Private/Incognito windows, and user-ignored domains are blocked locally before any data is saved.
- **Zero Keystrokes & Zero Form Inputs:** `src/contentScript.js` checks `CHECK_PAGE_ALLOWED` before attaching listeners, never binds keyboard/input events, and never reads `<input>`, `<textarea>`, `<select>`, or `[contenteditable]` values.
- **You Pick Data Unions (or Stay Local-Only):** Use checkboxes in **Settings** to pick which zero-PII Data Unions receive 15-minute rolled-up anonymous topic counts (`piiFields: 0`), or uncheck all to stay 100% local-only.
- **Pure B2B Revenue Split:** Zero wallet setup and zero individual consumer payouts — **96.5%** of Data Union USDC revenue supports verified websites & publishers (**3.5%** sustains the Fair Trade Data Foundation).

## Build & Test
```bash
node --test apps/passport-extension/test/firewall.test.mjs
node apps/passport-extension/scripts/build-zips.mjs
```
