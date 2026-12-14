# FTDP Solana Data Unions (`contracts-solana/`)

Solana Anchor implementations of Constant-Time MultiSplitter Data Unions:

- `admin-union/` (Anchor 0.30.1): Contribution-weighted, admin-controlled native **USDC / SPL Token** (and legacy SOL) Data Union splitter (`initialize`, `add_user`, `modify_shares`, `withdraw`, `transfer_ownership`, `release_unallocated`).
- `spl-union/` (Anchor 0.32.1): Token-2022 **transfer-hook** SPL share Data Union (`initialize`, `register`, `withdraw`, `initialize_extra_account_meta_list`, `transfer_hook`), updating Constant-Time Splitting accruals automatically on every SPL share transfer with live `mint.supply` burn reconciliation.

## Canonical Deployed Program IDs

| Program | Cluster | Program ID | Upgrade Authority / Notes |
|---|---|---|---|
| Admin USDC MultiSplitter (`admin-union/`) | **Mainnet-Beta** | `5wHkEuLUCebJJ99fTbCqDJsHd6sY2ydfabcUTSb1y8uK` | `8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui` (USDC: `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`) |
| SPL Transfer-Hook MultiSplitter (`spl-union/`) | **Mainnet-Beta** | `7SnCic1zDU5M7a4GvYTNHjZH7y4ykbrRknLC5nRmyFsw` | `8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui` |
| Admin USDC MultiSplitter (`admin-union/`) | **Devnet** | `22fCzmUfZDyEK8rYvAUsvAwdxgbreooZsnUfYLBU4hfh` | Verified via `contracts-solana/scripts/test-devnet-e2e.mjs` |
| SPL Transfer-Hook MultiSplitter (`spl-union/`) | **Devnet** | `9xy7QDAj6mb7HNJScUhuFFGiiy5sEkiLXapXsX4bn3ue` | Verified via `contracts-solana/scripts/test-devnet-spl-e2e.mjs` |

> **Note on local `declare_id!()`**: Local `Anchor.toml` and `src/lib.rs` keep localnet build IDs; GitHub Actions deployment workflows (`.github/workflows/solana-mainnet-deploy.yml`, `.github/workflows/solana-devnet-deploy.yml`) inject fresh program keypairs into `declare_id!()` at build time. See [DEPLOYING.md](./DEPLOYING.md) to deploy your own independent instance.
