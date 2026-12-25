# Fair Trade Data Protocol (FTDP)

> **In plain English:** Think of FTDP like a **sealed bank vault paired with a public notary receipt**. Websites keep sensitive visitor info locked away or shredded right in the browser, pool only safe anonymous trends into USDC-paying Data Unions (**96.5% websites / 3.5% Foundation**), and publish tiny public zero-PII math proofs (`piiFields: 0`) timestamped on Solana and saved permanently on Arweave — **never** uploading raw browsing data or personal info to a public blockchain.

An open-source, consent-first **B2B Data Union** & **Agentic Data Economy** protocol uniting:

- **Fair Trade Data Foundation (FTDF) Vision** (`https://fairtradedata.org`): Community-governed zero-PII Data Unions settling 100% in canonical USDC (**96.5% participating websites & publishers / 3.5% Fair Trade Data Foundation**).
- **Storage Layer Security (SLS v2) & Client-Side Privacy Firewall (`v1.5.0`)**: Consent-segregated user records (`anon`, `pii`, `flags`, `meta`), double-hashed Merkle consent proofs, per-deployment `HKDF-SHA256 + AES-256-GCM` PII vaults (with optional zero-knowledge-to-operator `v1-client:` wrapping via `x-ftdp-user-vault-key`), and browser-side PII shredding (`ftdp-snippet.js v1.5.0` + Cookie Bridge + Compliance PaaS opt-in/revocation capture).
- **Compliance Proof-as-a-Service & Auto-Compliant Smart Contact Lists (GDPR, CCPA & EU AI Act)**: Declarative `data-ftdp-compliance-list` HTML forms, `FTDP.recordOptIn()`, and zero-email local-hash `FTDP.recordRevocation()` with GDPR Art. 17 erasure tombstones (`/v1/compliance/*`), SaaS CRM feeds (`json | csv | hubspot | klaviyo | mailchimp`) that auto-exclude off-chain & Solana L1 Force-Revoke withdrawals, 196B BLS12-381 Groth16 + RISC Zero exclusion proofs, and the `ftdp_verify_compliance_epoch` MCP tool.
- **Private Data Unions & Enterprise Data Clean Rooms**: Invite-only permissioned Data Unions (`/v1/private-unions/*`) and multi-party zero-row Data Clean Rooms (`/v1/clean-rooms/*`) enforcing complementary k-anonymity, Discrete Gaussian zCDP, and per-key privacy odometers.
- **Agentic Data Economy (`x402`, Remote `/mcp`, KYA, Stewards, A2A RFDs & Access Control)**: Machine-readable discovery (`/.well-known/agent.json`, `/llms.txt`, `/openapi.json`), HTTP 402 pay-per-query USDC licensing, Streamable-HTTP JSON-RPC 2.0 MCP server (13 scoped tools incl. `ftdp_read_user_context`, `ftdp_verify_compliance_epoch` & `ftdp_verify_capability`) with scoped `ftdp_agt_...` keys, decentralized access control (`/v1/access/*`: portable Ed25519 capability keycards, zero-operator X25519 sealed envelopes & Solana `AccessGrant` companion PDAs), signed `FTDP_CONSENT_V1` provenance receipts, deterministic Know Your Agent (KYA) trust scoring, autonomous Steward Agents with 1-click Emergency Kill Switch, and Agent-to-Agent Request-for-Data (RFD) deal rooms.
- **ZK-Validium Decentralization Suite & Living History App (`v3.7.0`)**: Live BLS12-381 Groth16 epoch proving (`piiFields == 0` enforced in R1CS) + optional Railway RISC Zero zkVM STARK worker, permanent `$0.00` (<100 KB ArDrive Turbo) Arweave ANS-104 epoch receipts dual-anchored inside Solana Mainnet-Beta SPL Memo v2 transactions, permissionless Solana L1 **Consent Force-Revoke Escape Hatch** (`/v1/consent/force-revoke/*`), and 1-command federated zero-PII `defradb.rs` replicas (`FtdpPiiVault` never replicated) — independently verified in-browser by the **Living History App v3.7.0** Chrome/Brave/Firefox extension (with portable BYOC encrypted AI memory vaults & optional OpenRouter OAuth).
- **Constant-Time MultiSplitter Data Unions (Solana Mainnet-Beta & EVM)**: `O(1)` revenue splitting for unlimited shareholders on Solana (`admin-union` Anchor 0.30.1 & `spl-union` Token-2022 Anchor 0.32.1) and EVM (`MultiSplitter`, `AutoPullSplitter`, gasless EIP-712 updates).

Private applications (such as **Panorama Protocol** and **Top News**) and third-party sites connect to FTDP strictly as registered **Deployments** or via the 1-snippet zero-PII signal bridge, keeping app IP proprietary while participating in open, cryptographically verifiable Data Unions.

## Monorepo Architecture

```text
fair-trade-data-protocol/
├── .github/workflows/ci.yml       # Full CI pipeline (Contracts, SDK, Node, Cross-Stack E2E, Portal)
├── docker-compose.yml             # Self-hosted stack: ftdp-node + Source defradb.rs + FTDP Portal
├── LICENSE-NOTICE.md              # Open-source MIT / Apache-2.0 licensing & upstream attribution notice
├── docs/                          # Production readiness, mainnet launch runbook & security audit briefs
├── spec/                          # FTDP v1 Protocol Specification, Comment Protocol & Dual-Chain specs
├── contracts/                     # Hardened EVM MultiSplitter Data Unions, SLS v2 Access/Market & Factory
├── contracts-solana/              # Solana Anchor Admin & Token-2022 Transfer-Hook Data Unions
├── sdk/                           # @ftdp/sdk dual ESM/CJS library + embeddable ftdp-snippet.js (v1.5.0)
├── packages/
│   ├── agent-sdk/                 # @ftdp/agent-sdk (x402 auto-pay, MCP, Vercel AI / OpenAI / LangGraph adapters)
│   ├── da-anchor/                 # @ftdp/da-anchor shared Arweave ANS-104, Solana Memo v2 & RFC-6962 Merkle helpers
│   ├── ftdp-import/               # @ftdp/import streaming zero-PII log importer CLI (Nginx, Cloudflare, Vercel)
│   └── ftdp-eth-splitter/         # Standalone EVM MultiSplitter & AutoPull Solidity submodule
├── node/                          # @ftdp/node reference server (Ingest, DefraDB, x402, MCP, Compliance PaaS, ZK Prover)
├── zk/risc0-union-prover/         # Optional Railway Rust RISC Zero zkVM STARK worker + shared epoch circuit
├── apps/
│   ├── portal/                    # Unified fairtradedata.org Portal, Dashboard, Compliance Studio, Docs & Living History showcase
│   └── passport-extension/        # Living History App v3.7.0 (Chrome/Brave MV3 & Firefox Gecko Light Node + BYOC Vaults)
└── scripts/
    └── test-cross-stack.js        # Full SDK -> ftdp-node -> Solidity EVM cross-stack integration test
```

## Verify Everything Locally

```bash
# Runs Solidity contract tests, @ftdp/sdk build+tests (12), @ftdp/node build+tests (49),
# Cross-Stack SDK->Node->Solidity EVM test, and FTDP Portal TypeScript verification
npm run verify:all

# Additional package & extension suites
node --test apps/passport-extension/test/firewall.test.mjs   # Living History v3.7.0 firewall, Light Node & BYOC tests
npm run build --prefix packages/agent-sdk                   # @ftdp/agent-sdk dual ESM/CJS build
node --test packages/ftdp-import/test/parser.test.mjs       # @ftdp/import zero-PII parser tests
```

## Run the Self-Hosted Stack (Docker)

```bash
export FTDP_JWT_SECRET="$(openssl rand -hex 32)"
export FTDP_PII_MASTER_KEY="$(openssl rand -hex 32)"
export FTDP_API_KEY="$(openssl rand -hex 32)"        # Required in production (fail-closed operator auth)
export FTDP_ZK_SRS_SEED="$(openssl rand -hex 32)"    # Pins BLS12-381 Groth16 verifying key across restarts

# Optional: Solana + Arweave ($0 subsidized <100 KB) ZK-Validium dual-anchoring (Privy Server Wallet preferred)
export PRIVY_APP_ID="<your-privy-app-id>"
export PRIVY_APP_SECRET="<your-privy-app-secret>"
export FTDP_PRIVY_ANCHOR_WALLET_ID="<privy-solana-server-wallet-id>"
export FTDP_PRIVY_ANCHOR_WALLET_ADDRESS="<privy-solana-pubkey>"
# export FTDP_PRIVY_SPONSOR_GAS="true"               # Optional Privy gas sponsorship
# export FTDP_SOLANA_ANCHOR_SECRET_KEY="..."         # Self-hosted fallback if not using Privy
export FTDP_ARWEAVE_DA_ENABLED="true"                # Uploads strictly zero-PII epoch receipts only
# export FTDP_ARWEAVE_SOLANA_KEYPAIR="..."           # Optional separate Arweave ANS-104 Solana signer
export FTDP_SOLANA_REVOKE_INBOX_ADDRESS="<pubkey>"   # Optional custom L1 Force-Revoke inbox to poll

docker compose up --build
# FTDP Node API:  http://localhost:4000/health
# FTDP Portal UI: http://localhost:3000

# Federated Zero-PII DefraDB Replica (syncs FtdpAnonRecord/ConsentState P2P; NEVER replicates FtdpPiiVault)
FTDP_DEFRADB_PEERS="/dns4/primary-defradb/tcp/9171/p2p/<PEER_ID>" \
  docker compose --profile federated-replica up -d
# Replica Node API: http://localhost:4100/health
```
