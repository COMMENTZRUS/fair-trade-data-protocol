# Fair Trade Data Protocol (FTDP) — Production Launch & Handover Runbook

This runbook covers the final live-infrastructure, credential, and handover steps across **Milestones 1–6** for the standalone MIT/Apache-2.0 **Fair Trade Data Protocol** (`COMMENTZRUS/fair-trade-data-protocol`).

---

## 1. Custom Domains & Live Hosting (Milestone 2 — Final DNS Cutover)

### Live Staging & Production Deployments Already Running
- **Portal (Vercel `fair-trade-data-portal`)**: `https://fairtradedata.org` (and `https://fair-trade-data-portal.vercel.app`)
- **Hosted Auto-Capture Snippet (Vercel CDN)**: `https://fairtradedata.org/sdk/ftdp-snippet.js`
- **Reference Node (Railway `ftdp-staging` / `ftdp-node`, persistent `/data` volume, multi-origin CORS, Solana Ed25519 wallet auth)**: `https://ftdp-node-production.up.railway.app`
- **Apache-2.0/MIT DefraDB Sidecar (Railway `ftdp-staging` / `defradb`, `sourcenetwork/defradb.rs v0.20.0`, persistent `/data/defradb` volume)**: `http://defradb.railway.internal:9181`
- **Solana Mainnet-Beta Admin USDC MultiSplitter Union (Audited sBPFv3, native SPL USDC `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`, `u128` RPS + `unallocated` + self-signed withdraw)**: `5wHkEuLUCebJJ99fTbCqDJsHd6sY2ydfabcUTSb1y8uK` (upgrade authority: `8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui`, https://solscan.io/account/5wHkEuLUCebJJ99fTbCqDJsHd6sY2ydfabcUTSb1y8uK)
- **Solana Mainnet-Beta SPL Token-2022 Transfer-Hook Union (Audited sBPFv3, fixed supply + hook authority + delegated transfers + burn reconciliation)**: `7SnCic1zDU5M7a4GvYTNHjZH7y4ykbrRknLC5nRmyFsw` (upgrade authority: `8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui`, https://solscan.io/account/7SnCic1zDU5M7a4GvYTNHjZH7y4ykbrRknLC5nRmyFsw)
- **Solana Devnet Test Programs (Audited sBPFv3, Live E2E Verified)**: Admin USDC `22fCzmUfZDyEK8rYvAUsvAwdxgbreooZsnUfYLBU4hfh` & SPL Transfer-Hook `9xy7QDAj6mb7HNJScUhuFFGiiy5sEkiLXapXsX4bn3ue`

### DNS Records to Add at Your Registrar (`domaincontrol.com` / GoDaddy)
1. **Apex Portal (`fairtradedata.org`)** — already registered in Vercel project `fair-trade-data-portal`:
   - Type: `A` | Name: `@` | Value: `76.76.21.21`
2. **API Node (`api.fairtradedata.org`)**:
   - In Railway dashboard → `ftdp-staging` → `ftdp-node` → Settings → Networking → Custom Domain → add `api.fairtradedata.org`, then add the CNAME record shown by Railway at your registrar.
   - Once DNS resolves, update `VITE_FTDP_NODE_URL=https://api.fairtradedata.org` in Vercel and redeploy `apps/portal`.

### Bootstrap `defradb.rs` Zanzibar ACP Policies & Schemas
```bash
DEFRADB_URL=http://127.0.0.1:9181 ./node/defradb/bootstrap-defradb.sh
```
*(Run from a container or private network tunnel with access to `defradb-rs:9181` before setting `FTDP_STORAGE_DRIVER=defradb` on `ftdp-node`.)*

---

## 2. Activate GitHub Actions CI (Milestone 1)

`docs/ci.workflow.yml` runs Solidity (`solc-js` + Hardhat), 60-step EVM fuzz invariants, `@ftdp/sdk`, `@ftdp/node`, cross-stack E2E, ecosystem examples, live smoke test, Portal build, and Rust LensVM WASM compilation (`wasm32-unknown-unknown`).

```bash
gh auth refresh -s workflow
git mv docs/ci.workflow.yml .github/workflows/ci.yml
git commit -m "ci: activate GitHub Actions workflow"
git push origin main
```

---

## 3. Canonical Solana Devnet Deployment (Milestone 3)

FTDP's canonical live deployment chain is **Solana** (`Devnet` → `Mainnet-Beta`), using FTDP's standalone Anchor MultiSplitter Data Union programs (`contracts-solana/`, strictly independent from Panorama):

```bash
# Admin-Controlled MultiSplitter Data Union (u128 fixed-point RPS)
cd contracts-solana/admin-union
anchor build && anchor keys sync && anchor deploy --provider.cluster devnet

# Token-2022 Transfer-Hook SPL Data Union (u128 fixed-point RPS)
cd ../spl-union
anchor build && anchor keys sync && anchor deploy --provider.cluster devnet
```

### Optional EVM Reference Deployment (Gnosis Chiado / Ethereum Sepolia)
If deploying the optional MIT EVM reference contracts (`contracts/`):
```bash
node contracts/scripts/deploy-live-evm.js --network gnosisChiado --with-3tier-union --dry-run
node contracts/scripts/deploy-live-evm.js --network gnosisChiado --with-3tier-union
```

---

## 4. Publish `@ftdp/sdk` to npm (Milestone 4)

```bash
npm login
cd sdk
npm run build
npm pack --dry-run
npm publish --access public
```
*(Note: If the `@ftdp` npm org isn't registered yet, create the `ftdp` organization on npmjs.com first or publish under `@fairtradedata/sdk`.)*

---

## 5. Pre-Mainnet External Security Audit (Milestone 5)

Hand off [`docs/SECURITY-AUDIT-BRIEF.md`](./SECURITY-AUDIT-BRIEF.md) covering:
- EVM contracts (`contracts/contracts/`: MultiSplitter CTS, AutoPull, EIP-712, SLS Core, Phase 4 v2)
- Standalone Solana programs (`contracts-solana/admin-union` & `spl-union` checked `u128` RPS + Token-2022 transfer hook)
- Privacy & PII Vault boundary (`node/src/piiCrypto.ts`, `node/src/domains.ts`, `sdk/scripts/build-snippet.js`)

---

## 6. Mainnet Launch & FTDF Multisig Handover (Milestone 6)

1. Complete external security audit sign-off using [`docs/SECURITY-AUDIT-BRIEF.md`](./SECURITY-AUDIT-BRIEF.md).
2. Provision production **Squads v4 Multisig** on Solana `mainnet-beta` and fund the Mainnet deployer keypair (stored as GitHub Actions secret `SOLANA_MAINNET_KEYPAIR_JSON`).
3. Run the automated GitHub Actions workflow **`.github/workflows/solana-mainnet-deploy.yml`** with:
   - `confirm`: `DEPLOY-MAINNET-BETA`
   - `squads_multisig_authority`: `<FTDF Squads v4 Vault / Authority Pubkey>`
   - `program`: `both`
   The workflow automatically runs `anchor build && anchor keys sync && anchor build && anchor deploy --provider.cluster mainnet` and transfers program upgrade authority to the Squads v4 Multisig via `solana program set-upgrade-authority`.
4. *(Optional EVM)* If deploying the optional EVM suite on Gnosis Chain or Ethereum, deploy behind a Gnosis Safe (`FTDF_MULTISIG_ADDRESS`):
   ```bash
   FTDF_MULTISIG_ADDRESS=0x... USDC_ADDRESS=0x... \
     node contracts/scripts/deploy-live-evm.js --network gnosis --with-3tier-union
   ```
5. Flip `FTDP_SEED_DEMO=false`, `FTDP_ENABLE_WORKERS=true`, `FTDP_SOLANA_CLUSTER=mainnet-beta`, `FTDP_SOLANA_ADMIN_SPLITTER_PDA=<initialized-pda>`, and `FTDP_CORS_ORIGIN=https://fairtradedata.org` on `ftdp-node`, and publish the Mainnet Program IDs & Solscan links in `apps/portal`.
