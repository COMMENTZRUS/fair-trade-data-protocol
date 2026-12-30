# Living History App (`v3.14.0`) — Trustless Solana + Arweave ZK-Validium Light Node & Local Encrypted Vault (MIT)

Your private, searchable **Living History** inside Chrome, Brave, and Firefox — with built-in AI memory chat, Privacy Shield, an optional **100% local AES-256-GCM Encrypted Personal Vault (FHE-ready)**, and a **true cryptographic Browser ZK-Validium Light Verification Node** (in-browser BLS12-381 Groth16 pairing verifier + pinned verifying key & RISC Zero `imageId` + Solana Mainnet-Beta multi-RPC cross-check + permanent Arweave DA proof links + federated custom node URL + 1-click Escape Hatch).

## Core Guarantees
- **True In-Browser Groth16 Pairing Verification:** `src/bls12381Groth16.js` (unminified pure-JS `@noble/curves/bls12-381`, MIT, zero WASM, zero `eval`) mathematically verifies every Data Union's 196-byte BLS12-381 Groth16 SNARK (`piiFields == 0`) right on your device CPU against the hardcoded `PINNED_GROTH16_VK` and `PINNED_RISC0_IMAGE_ID` in `src/pinnedTrustAnchor.js`. Even a compromised API server cannot forge a passing proof.
- **Solana Mainnet-Beta Multi-RPC Cross-Check:** Independently queries 2 public Solana Mainnet-Beta RPCs to verify FTDP's live `admin-union` & `spl-union` programs, Splitter PDA ownership, and finalized SPL Memo epoch anchor transactions (`ftdp:zk-epoch:v1|...`).
- **Local-First Memory:** Non-sensitive browsing sessions are organized right on your device (`storage.local`). Export or clear all sessions anytime.
- **Strict Privacy Shield:** Banking, medical/healthcare, webmail, auth/login/checkout routes (including SPA hash routes), crypto wallets/exchanges, government sites, localhost/intranet hosts, Private/Incognito windows, and user-ignored domains are blocked locally before any data is saved.
- **Zero Keystrokes & Opt-In Local Encrypted Vault (`v3.13.0`):** `src/contentScript.js` checks `CHECK_PAGE_ALLOWED` before attaching listeners and **never** binds `keydown`, `keyup`, `keypress`, `input`, or `change` listeners. Both optional vault capture modes are **OFF by default** and stay **100% local & AES-256-GCM encrypted in-browser** (never sent to Data Unions or cloud backup):
  - *Sanitized website content:* visible main-article prose (`<= 2,500` chars), PII-scrubbed locally.
  - *Save-on-submit profile entries:* passive `submit`-only capture of allowlisted non-sensitive fields (`email`, `name`, `phone`, `postal-code`, `address`, `organization`); hard-blocks `password`, `hidden`, `cc-*`, `one-time-code`, SSNs, health/tax/banking fields, and auth/checkout forms.
  - *Coarse location & traits:* optional local city/ZIP3 override + user-entered traits stored inside the encrypted vault (`PBKDF2-SHA256 600,000 iter + AES-256-GCM` with `RSA-OAEP-2048` sealed inbox when locked under a passphrase).
  - *FHE-ready export:* exports a typed plain schema (`tfhe` | `bfv` | `ckks`). Note: AES-256-GCM ciphertexts are **not** directly FHE-computable and must be re-encrypted under the target FHE scheme's public key on-device before any external compute.
- **Pure B2B Revenue Split:** Zero wallet setup and zero individual consumer payouts — **96.5%** of Data Union USDC revenue supports verified websites & publishers (**3.5%** sustains the Fair Trade Data Foundation).

## Build & Test
```bash
node apps/passport-extension/scripts/build-zk-verifier.mjs
node --test apps/passport-extension/test/firewall.test.mjs
node apps/passport-extension/scripts/build-zips.mjs
```
