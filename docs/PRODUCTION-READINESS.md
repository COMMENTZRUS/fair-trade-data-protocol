# FTDP Production Readiness & Launch Runbook

> **Historical PDF Archives:** `docs/FTDP-Security-Audit-Package.pdf` (Nov 29) and `docs/FTDP-Post-Audit-Remediation-Report.pdf` (Dec 6) are pre-remediation historical archives predating the Dec 27–28 hardening pass; regenerate both before external auditor or partner distribution.

## 1. Open-Source Breakout Verification (Panorama vs. FTDP)

- **Public Open-Source Repos (FTDF)**:
  - `spec/` — Protocol RFCs, JSON record & comment schemas, Merkle consent format, USDC-only `96.5% / 3.5%` Data Union economics.
  - `contracts/` — Hardened Constant-Time MultiSplitter Data Unions, `ClientConfigManager`, `AccessPermissions`, `Market`, `DataUnionFactory`, `RiscZeroUnionSettlement.sol`, `ComputeToDataEscrow.sol`, `DataCleanRoomEscrow.sol`, `PrivateDataUnionRegistry.sol` (optional legacy EVM `FtdToken.sol`, `FtdAccessStaking.sol`, and `DataUnionGovernor.sol` are opt-in reference only behind `DEPLOY_LEGACY_FTD_TOKEN=true`).
  - `contracts-solana/` — Solana Anchor Admin & Token-2022 Transfer-Hook Data Unions.
  - `zk/` — `zk/risc0-union-prover/` RISC Zero zkVM guest/host prover for zero-PII epoch receipts.
  - `packages/da-anchor/`, `packages/agent-sdk/`, `packages/ftdp-import/` — Arweave/Solana Memo DA anchoring, x402/MCP agent SDK, and keyed zero-PII historical importer.
  - `sdk/` — `@ftdp/sdk` + embeddable browser snippet (`dist/ftdp-snippet.js`).
  - `node/` — Self-hostable `ftdp-node` reference server (`Dockerfile`, `railway.json` `"dockerfilePath": "node/Dockerfile"`, `docker-compose.yml`, `node/src/agentic/`).
  - `apps/portal/` — Unified `fairtradedata.org` landing, SLS Dashboard, Compliance Proofs, Data Union Claim Center, and Marketplace UI.
- **Private Company Scope (Panorama / Top News)**:
  - Keep proprietary feeds, ranking/curation engines, AI pipelines, user accounts, and editorial tooling closed-source.
  - Integrate via `@ftdp/sdk` or `ftdp-snippet.js` using registered `bytes32 deploymentId`s and Tier-2 `AutoPullSplitter` Data Unions.

## 2. Pre-Mainnet Security Audit Checklist

### EVM Contracts (`contracts/`)
All 5 findings from the upstream `multisplitter-eth` review have been patched and covered by regression tests:
- [x] `AbstractSplitter.saveRPS()` early-return bug fixed (`continue` across all supported tokens + sub-precision dust guard).
- [x] `AdminControlledSplitter.init()` & `ERC20SharesSplitter.init()` wire `upstreamSplitter_` parameter properly.
- [x] `AdminControlledSplitter.setSharesMultiMeta()` EIP-712 `(nonce, deadline)` order and internal `_setShares()` fixed for third-party relayers.
- [x] `AutoPullSplitter._withdraw()` pulls upstream liquidity on demand; `ReentrancyGuard`, `SafeERC20`, and low-level ETH `.call` enforced across all splitters.
- [x] `VotesSplitterShare` & `DynamicSplitterShare` clone-safe custom `name()` / `symbol()` and optional minter role.
- [x] Relicensed under **MIT / Apache-2.0** across EVM and Solana MultiSplitter contracts (`LICENSE` & `LICENSE-NOTICE.md`).
- [ ] External smart-contract security audit completed (covering `Market`, `AccessPermissions`, `ClientConfigManager`, `DataUnionFactory`, `splitter/*`, `RiscZeroUnionSettlement.sol`, `ComputeToDataEscrow.sol`, `DataCleanRoomEscrow.sol`, `PrivateDataUnionRegistry.sol`, and `zk/risc0-union-prover/`; optional legacy `FtdToken`/`FtdAccessStaking`/`DataUnionGovernor` excluded from canonical USDC-only deployment).

### Solana Programs (`contracts-solana/`)
- [x] Mainnet-Beta program IDs deployed via pinned `sBPFv3` CI build (`admin-union`: `5wHkEuLUCebJJ99fTbCqDJsHd6sY2ydfabcUTSb1y8uK`, `spl-union`: `7SnCic1zDU5M7a4GvYTNHjZH7y4ykbrRknLC5nRmyFsw`).
- [ ] Upgrade authority (`8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui` — current single-signer/guarded-beta authority, distinct from deployer `F492nBY4JzRBaYWtM2uXj3v6Eu4twj9tyiHkg5uXrAJP`) transferred to FTDF Squads v4 multisig (or `--final` after external audit).

### Off-Chain Node (`node/`), Agentic Runtime (`node/src/agentic/`) & Packages
- [x] Strict physical separation of `anonRecords` (`ftdp-state.json`) and `piiVault` (`ftdp-pii-vault.json`).
- [x] Runtime schema validation against `spec/schemas/record.schema.json`.
- [x] Rate limiting, `1 MiB` payload cap, security headers, EIP-191 wallet auth + HMAC-SHA256 JWTs, graceful shutdown.
- [ ] Production secrets set via secret manager (`FTDP_API_KEY`, `FTDP_JWT_SECRET`, `FTDP_RPC_URL`, `FTDP_ACCESS_PERMISSIONS_ADDRESS`).
- [ ] If enabling `FTDP_STORAGE_DRIVER=defradb`, ensure `DEFRA_KEYRING_SECRET` and operator identity (`ftdp-operator`) are provisioned before running `node/defradb/bootstrap-defradb.sh` (or run via `node/defradb/entrypoint.sh` with `DEFRADB_REQUIRE_ACP=true`) and pass `DEFRADB_ANON_POLICY_ID`, `DEFRADB_PII_POLICY_ID`, and `DEFRADB_IDENTITY_TOKEN` to `ftdp-node`.
- [ ] TLS termination behind reverse proxy / CDN + encrypted backups for `piiVault` (or Postgres adapter for high throughput).

## 3. Production EVM Deployment Steps

```bash
export DEPLOYER_PRIVATE_KEY="0x..."
export FTDF_MULTISIG_ADDRESS="0x..." # Gnosis Safe on Base / Gnosis / Mainnet
export USDC_ADDRESS="0x..."
# Optional legacy EVM reference only — canonical FTDP settles 100% in USDC (zero utility tokens required):
# export FTD_TOKEN_ADDRESS="0x..."

cd contracts
npm run compile:solc
node scripts/deploy-live-evm.js --network <gnosis|mainnet|gnosisChiado|sepolia> --with-3tier-union
```

Verify the generated manifest in `contracts/deployments/<network>.json`, confirm `owner()` on `ClientConfigManager`, `AccessPermissions`, and `DataUnionFactory` all equal `FTDF_MULTISIG_ADDRESS`, and publish verified contract source on the block explorer.

## 4. Onboarding Panorama & Top News as First-Party Deployments

1. Register `deployment:panorama-v1` and `deployment:top-news-v1` in `ClientConfigManager`.
2. Deploy **Tier-1 Root Union** (`News & Curation Data Union`) and **Tier-2 AutoPull Sub-Splitters** (`Panorama Contributor Pool`, `Top News Contributor Pool`) via `DataUnionFactory`.
3. Configure Tier-1 shares (e.g., 3.5% FTDF Treasury, 56.5% Panorama Sub-Splitter, 40% Top News Sub-Splitter).
4. Embed `@ftdp/sdk` or `ftdp-snippet.js` into Panorama and Top News to stream consented records to `ftdp-node`.
5. Schedule periodic jobs to:
   - Commit `GET /api/v1/deployments/:id/merkle/root` to `AccessPermissions.setOptInMerkleRoot()`.
   - Run `POST /api/v1/unions/:id/meter`, sign `SetSharesMulti` via EIP-712, and submit to `AdminControlledSplitter.setSharesMultiMeta()`.
6. List dataset offers on `Market.sol` with `beneficiary = Tier-1 Root Data Union`.
