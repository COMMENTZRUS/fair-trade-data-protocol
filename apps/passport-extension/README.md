# Fair Trade Data Passport — Opt-In Zero-PII Browser Extension (MIT)

The **Fair Trade Data Passport** is an open-source, strictly opt-in Chrome, Brave, Edge, and Firefox (Manifest V3) browser extension that lets users voluntarily contribute coarse open-web topic trends into Fair Trade Data Unions and earn a direct share of USDC payouts (**96.5% Contributors / 3.5% Fair Trade Data Foundation**).

## Privacy-First Architecture & Browser Light Verification Node (`v1.1.0`, `piiFields: 0`)
- **Starts OFF by default:** Nothing is classified or sent until you flip the Master ON/OFF switch yourself.
- **Browser Light Verification Node (Optional):** Turn on Light Node Mode to independently audit Data Union Consent Merkle Roots, schema hashes, and `piiFields === 0` guarantees every 10 minutes via lightweight `chrome.alarms` (zero battery drain) and earn **+25 bonus USDC share units** per verified attestation.
- **Zero Webpage Injection:** Never injects scripts into pages, never reads cookies, never reads form inputs, and never inspects Incognito / Private windows.
- **Built-In Sensitive Domain Firewall:** Automatically ignores banking, brokerage, healthcare/MyChart, webmail, messaging, auth/login/SSO, password managers, crypto wallets/exchanges, `.gov`/`.mil`, cloud docs, adult sites, localhost/private IPs, and any custom domain you block.
- **Coarse Topic Buckets Only:** Strips URL query strings, hostnames, and page titles locally and emits **only** a coarse hyphenated topic slug (e.g. `running-shoes`, `clean-energy`, `artificial-intelligence`) plus dwell bucket and time-of-day bucket — verified fail-closed (`400 pii_forbidden`) on the FTDP Node.

## Install Locally (Chrome / Brave / Edge)
1. Unzip `fair-trade-data-passport-extension.zip` into a folder on your computer.
2. Open `chrome://extensions` (or `brave://extensions` / `edge://extensions`).
3. Enable **Developer mode** (top right), click **Load unpacked**, and select the unzipped folder.
4. Click the **Fair Trade Data Passport** icon in your toolbar, paste your Solana or Ethereum USDC wallet, and flip the Master Switch **ON** whenever you want to earn.

## Install Locally (Firefox)
1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…** and select `manifest.json` inside the unzipped folder.
