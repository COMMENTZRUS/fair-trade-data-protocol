# Living History App (`v3.11.0`) — Trustless Solana + Arweave ZK-Validium Light Node (MIT)

Your private, searchable **Living History** inside Chrome, Brave, and Firefox — with built-in AI memory chat, zero-keystroke Privacy Shield, and a **true cryptographic Browser ZK-Validium Light Verification Node** (in-browser BLS12-381 Groth16 pairing verifier + pinned verifying key & RISC Zero `imageId` + Solana Mainnet-Beta multi-RPC cross-check + permanent Arweave DA proof links + federated custom node URL + 1-click Escape Hatch).

## Core Guarantees
- **True In-Browser Groth16 Pairing Verification:** `src/bls12381Groth16.js` (unminified pure-JS `@noble/curves/bls12-381`, MIT, zero WASM, zero `eval`) mathematically verifies every Data Union's 196-byte BLS12-381 Groth16 SNARK (`piiFields == 0`) right on your device CPU against the hardcoded `PINNED_GROTH16_VK` and `PINNED_RISC0_IMAGE_ID` in `src/pinnedTrustAnchor.js`. Even a compromised API server cannot forge a passing proof.
- **Solana Mainnet-Beta Multi-RPC Cross-Check:** Independently queries 2 public Solana Mainnet-Beta RPCs to verify FTDP's live `admin-union` & `spl-union` programs, Splitter PDA ownership, and finalized SPL Memo epoch anchor transactions (`ftdp:zk-epoch:v1|...`).
- **Local-First Memory:** Non-sensitive browsing sessions are organized right on your device (`storage.local`). Export or clear all sessions anytime.
- **Strict Privacy Shield:** Banking, medical/healthcare, webmail, auth/login/checkout routes (including SPA hash routes), crypto wallets/exchanges, government sites, localhost/intranet hosts, Private/Incognito windows, and user-ignored domains are blocked locally before any data is saved.
- **Zero Keystrokes & Zero Form Inputs:** `src/contentScript.js` checks `CHECK_PAGE_ALLOWED` before attaching listeners, never binds keyboard/input events, and never reads `<input>`, `<textarea>`, `<select>`, or `[contenteditable]` values.
- **Pure B2B Revenue Split:** Zero wallet setup and zero individual consumer payouts — **96.5%** of Data Union USDC revenue supports verified websites & publishers (**3.5%** sustains the Fair Trade Data Foundation).

## Build & Test
```bash
node apps/passport-extension/scripts/build-zk-verifier.mjs
node --test apps/passport-extension/test/firewall.test.mjs
node apps/passport-extension/scripts/build-zips.mjs
```
