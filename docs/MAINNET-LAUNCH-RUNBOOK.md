# Fair Trade Data Protocol (FTDP) — Production Launch & Handover Runbook

This runbook covers the final live-infrastructure, credential, and handover steps across **Milestones 1–6** for the standalone MIT/Apache-2.0 **Fair Trade Data Protocol** (`COMMENTZRUS/fair-trade-data-protocol`).

---

## 1. Custom Domains & Live Hosting (Milestone 2 — Final DNS Cutover)

### Live Staging & Production Deployments Already Running
- **Portal (Vercel `fair-trade-data-portal`)**: `https://fairtradedata.org` (and `https://fair-trade-data-portal.vercel.app`)
- **Hosted Auto-Capture Snippet (Vercel CDN)**: `https://fairtradedata.org/sdk/ftdp-snippet.js`
- **Reference Node (Railway `ftdp-staging` / `ftdp-node`, persistent `/data` volume, multi-origin CORS, Solana Ed25519 wallet auth)**: `https://ftdp-node-production.up.railway.app`
- **Apache-2.0/MIT DefraDB Sidecar (Railway `ftdp-staging` / `defradb`, `sourcenetwork/defradb.rs v0.20.0`, persistent `/data/defradb` volume)**: `http://defradb.railway.internal:9181`
- **Solana Mainnet-Beta Admin USDC MultiSplitter Union (Audited sBPFv3, native SPL USDC `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`, `u128` RPS + `unallocated` + self-signed withdraw)**: `5wHkEuLUCebJJ99fTbCqDJsHd6sY2ydfabcUTSb1y8uK` (current single-signer/guarded-beta upgrade authority: `8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui` — distinct from deployer `F492nBY4JzRBaYWtM2uXj3v6Eu4twj9tyiHkg5uXrAJP`; Squads v4 multisig handover pending post-audit, https://solscan.io/account/5wHkEuLUCebJJ99fTbCqDJsHd6sY2ydfabcUTSb1y8uK)
- **Solana Mainnet-Beta SPL Token-2022 Transfer-Hook Union (Audited sBPFv3, fixed supply + hook authority + delegated transfers + burn reconciliation)**: `7SnCic1zDU5M7a4GvYTNHjZH7y4ykbrRknLC5nRmyFsw` (current single-signer/guarded-beta upgrade authority: `8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui` — Squads v4 multisig handover pending post-audit, https://solscan.io/account/7SnCic1zDU5M7a4GvYTNHjZH7y4ykbrRknLC5nRmyFsw)
- **Solana Devnet Test Programs (Audited sBPFv3, Live E2E Verified)**: Admin USDC `22fCzmUfZDyEK8rYvAUsvAwdxgbreooZsnUfYLBU4hfh` & SPL Transfer-Hook `9xy7QDAj6mb7HNJScUhuFFGiiy5sEkiLXapXsX4bn3ue`

### DNS Records to Add at Your Registrar (`domaincontrol.com` / GoDaddy)
1. **Apex Portal (`fairtradedata.org`)** — already registered in Vercel project `fair-trade-data-portal`:
   - Type: `A` | Name: `@` | Value: `76.76.21.21`
2. **API Node (`api.fairtradedata.org`)**:
   - In Railway dashboard → `ftdp-staging` → `ftdp-node` → Settings → Networking → Custom Domain → add `api.fairtradedata.org`, then add the CNAME record shown by Railway at your registrar.
   - Once DNS resolves, update `VITE_FTDP_NODE_URL=https://api.fairtradedata.org` in Vercel and redeploy `apps/portal`.

### Bootstrap `defradb.rs` Zanzibar ACP Policies & Schemas
```bash
# Prerequisite (when running bootstrap-defradb.sh manually against an uninitialized keyring):
# Ensure DEFRA_KEYRING_SECRET is set and the operator identity exists (bootstrap-defradb.sh also provisions it idempotently):
export FTDP_OPERATOR_IDENTITY=ftdp-operator
defradb keyring generate "${FTDP_OPERATOR_IDENTITY}" --rootdir "${DEFRADB_DATA_DIR:-/data/defradb}" \
  || defradb keyring new "${FTDP_OPERATOR_IDENTITY}" --rootdir "${DEFRADB_DATA_DIR:-/data/defradb}" || true

DEFRADB_URL=http://127.0.0.1:9181 ./node/defradb/bootstrap-defradb.sh
```
*(Run from a container or private network tunnel with access to `defradb-rs:9181` before setting `FTDP_STORAGE_DRIVER=defradb` on `ftdp-node`. When started via `node/defradb/entrypoint.sh` with `DEFRADB_REQUIRE_ACP=true`, identity provisioning and idempotent ACP/schema bootstrapping run automatically.)*

---

## 2. GitHub Actions CI (Milestone 1 — Active)

`.github/workflows/ci.yml` is already active and runs Solidity (`solc-js` + Hardhat via `npm ci`), 60-step EVM fuzz invariants, `@ftdp/da-anchor`, `@ftdp/agent-sdk`, `@ftdp/sdk`, `@ftdp/node`, cross-stack E2E, ecosystem examples, live smoke test, Portal build (via `npm ci` + `ftdp-snippet.js` parity check against `sdk/scripts/build-snippet.js`), `extension-and-plugins` (Living History firewall, `@ftdp/import`, Shopify HMAC/App Proxy, connector syntax checks, plugin ZIP parity, and optional `php -l`), Solana unit tests & `sBPFv3` builds (`--tools-version v1.58 --arch v3`), `risc0-prover` (SHA-256 verified `rzup` installer via `vars.RZUP_INSTALLER_SHA256`, `--locked` build), Docker smoke test, `security-audit` gate (high/critical prod vulns), and Rust LensVM WASM compilation (`wasm32-unknown-unknown`). Root `railway.json` pins `"dockerfilePath": "node/Dockerfile"`.

All GitHub Actions workflows pin third-party actions to immutable 40-char commit SHAs, set `persist-credentials: false` on every checkout, and enforce least-privilege `permissions: contents: read` (plus `id-token: write` only in `publish-sdk.yml`). Note: commit the root workspace `package-lock.json` so `ci.yml` and `publish-sdk.yml` run strictly under `npm ci`, and set the `RZUP_INSTALLER_SHA256` repository variable for `risc0-prover`.

---

## 3. Canonical Solana Devnet Deployment (Milestone 3)

FTDP's canonical live deployment chain is **Solana** (`Devnet` → `Mainnet-Beta`), using FTDP's standalone Anchor MultiSplitter Data Union programs (`contracts-solana/`, strictly independent from Panorama). Both `.github/workflows/solana-devnet-deploy.yml` and `.github/workflows/solana-mainnet-deploy.yml` build with pinned Agave `v2.1.21` (SHA-256 verified) and `cargo build-sbf --tools-version v1.58 --arch v3`:

```bash
# Admin-Controlled MultiSplitter Data Union (u128 fixed-point RPS, sBPFv3)
cd contracts-solana/admin-union
cargo build-sbf --tools-version v1.58 --arch v3 \
  --manifest-path programs/multi-splitter-solana/Cargo.toml \
  --sbf-out-dir target/deploy
solana program write-buffer target/deploy/multi_splitter_solana.so --url devnet

# Token-2022 Transfer-Hook SPL Data Union (u128 fixed-point RPS, sBPFv3)
cd ../spl-union
cargo build-sbf --tools-version v1.58 --arch v3 \
  --manifest-path programs/multi-splitter-solana/Cargo.toml \
  --sbf-out-dir target/deploy
solana program write-buffer target/deploy/multi_splitter_solana.so --url devnet
```

### Optional EVM Reference Deployment (Gnosis Chiado / Ethereum Sepolia)
If deploying the optional MIT EVM reference contracts (`contracts/`):
```bash
node contracts/scripts/deploy-live-evm.js --network gnosisChiado --with-3tier-union --dry-run
node contracts/scripts/deploy-live-evm.js --network gnosisChiado --with-3tier-union
```

---

## 4. Publish `@ftdp/sdk`, `@ftdp/agent-sdk` & `@ftdp/da-anchor` to npm (Milestone 4)

Commit the root workspace `package-lock.json` first so `.github/workflows/publish-sdk.yml` can run `npm ci --workspace=...` reproducibly. You can publish any of `sdk`, `packages/agent-sdk`, or `packages/da-anchor` via the **Publish `@ftdp/*` Packages to npm** workflow, or locally:

```bash
npm login
npm run build --prefix sdk
npm pack --dry-run --prefix sdk
npm publish --access public --prefix sdk
```
*(Note: If the `@ftdp` npm org isn't registered yet, create the `ftdp` organization on npmjs.com first or publish under `@fairtradedata/sdk`.)*

---

## 5. Pre-Mainnet External Security Audit (Milestone 5)

> **Historical PDF Archives:** `docs/FTDP-Security-Audit-Package.pdf` (Nov 29) and `docs/FTDP-Post-Audit-Remediation-Report.pdf` (Dec 6) predate the Dec 27–28 remediation pass and must be regenerated before external sharing.

Hand off [`docs/SECURITY-AUDIT-BRIEF.md`](./SECURITY-AUDIT-BRIEF.md) covering:
- Standalone Solana programs (`contracts-solana/admin-union` & `spl-union` checked `u128` RPS + Token-2022 transfer hook)
- ZK prover & DA/SDK packages (`zk/risc0-union-prover/`, `packages/da-anchor/`, `packages/agent-sdk/`, `packages/ftdp-import/`)
- Privacy, agentic runtime & PII Vault boundary (`node/src/piiCrypto.ts`, `node/src/solanaAuth.ts`, `node/src/domains.ts`, `node/src/agentic/`, `sdk/scripts/build-snippet.js`)
- Optional EVM reference contracts (`contracts/contracts/`: MultiSplitter CTS, AutoPull, EIP-712, SLS Core, `RiscZeroUnionSettlement.sol`, `ComputeToDataEscrow.sol`, `DataCleanRoomEscrow.sol`, `PrivateDataUnionRegistry.sol`; note `FtdToken.sol`, `FtdAccessStaking.sol`, and `DataUnionGovernor.sol` are optional legacy reference contracts only — canonical FTDP settles 100% in USDC with zero utility tokens)

---

## 6. Mainnet Launch & FTDF Multisig Handover (Milestone 6)

1. Complete external security audit sign-off using [`docs/SECURITY-AUDIT-BRIEF.md`](./SECURITY-AUDIT-BRIEF.md).
2. Provision production **Squads v4 Multisig** on Solana `mainnet-beta` and fund the Mainnet deployer keypair (stored as GitHub Actions secret `SOLANA_MAINNET_KEYPAIR_JSON`).
3. Run the automated GitHub Actions workflow **`.github/workflows/solana-mainnet-deploy.yml`** (protected by the `mainnet-operations` environment gate) with:
   - `confirm`: `DEPLOY-MAINNET-BETA`
   - `squads_multisig_authority`: `<FTDF Squads v4 Vault / Authority Pubkey>`
   - `program`: `both`
   - `deploy_mode`: `write-buffer` (default, Squads v4 multisig safe)
   The workflow verifies the pinned Agave `v2.1.21` installer SHA-256, checks `declare_id!` against the live Mainnet program IDs, builds with `cargo build-sbf --tools-version v1.58 --arch v3`, runs `solana program write-buffer`, and hands buffer authority to the Squads v4 Multisig via `solana program set-buffer-authority` (or uses `solana program set-upgrade-authority` when `deploy_mode` is `upgrade` or `fresh-deploy`).
4. *(Optional EVM)* If deploying the optional EVM suite on Gnosis Chain or Ethereum, deploy behind a Gnosis Safe (`FTDF_MULTISIG_ADDRESS`):
   ```bash
   FTDF_MULTISIG_ADDRESS=0x... USDC_ADDRESS=0x... \
     node contracts/scripts/deploy-live-evm.js --network gnosis --with-3tier-union
   ```
5. Flip `FTDP_SEED_DEMO=false`, `FTDP_ENABLE_WORKERS=true`, `FTDP_SOLANA_CLUSTER=mainnet-beta`, `FTDP_SOLANA_ADMIN_SPLITTER_PDA=<initialized-pda>`, and `FTDP_CORS_ORIGIN=https://fairtradedata.org` on `ftdp-node`, and publish the Mainnet Program IDs & Solscan links in `apps/portal`.
