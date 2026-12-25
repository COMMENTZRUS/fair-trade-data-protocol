# FTDP Smart Contract & Off-Chain Security Audit Brief

This document prepares the **Fair Trade Data Protocol (`fair-trade-data-protocol`)** codebase for independent external security auditing prior to mainnet fund deployment.

## 1. Scope & Contract Inventory (MIT Licensed)

### EVM Contracts (`contracts/contracts/` — Solidity `^0.8.24`, compiled with `solc 0.8.26`, `viaIR: true`)
1. **Constant-Time MultiSplitter Data Unions (`splitter/`)**:
   - `AbstractSplitter.sol`, `AutoPullSplitter.sol`, `AdminControlledSplitter.sol`, `ERC20SharesSplitter.sol`, `Beneficiary.sol`, `SplitterShare.sol`, `DynamicSplitterShare.sol`, `VotesSplitterShare.sol`
2. **Storage Layer Security & Marketplace (`sls/` & Root)**:
   - `ClientConfigManager.sol`, `AccessPermissions.sol`, `Market.sol`, `DataUnionFactory.sol`
3. **Modular v2 Ecosystem Contracts (`v2/`)**:
   - `FtdToken.sol`, `FtdAccessStaking.sol`, `DataUnionGovernor.sol`, `ComputeToDataEscrow.sol`, `DataCleanRoomEscrow.sol`, `PrivateDataUnionRegistry.sol`

### Standalone Solana Anchor Programs (`contracts-solana/`)
1. `contracts-solana/admin-union/` — Admin-controlled O(1) native **USDC / SPL Token** (and legacy SOL) splitter (`sBPFv3`), upgraded with checked **`u128` ceiling-accounted RPS**, `unallocated` parking + `release_unallocated` (FTDP-M1), self-signed withdraw guard (FTDP-L2), `shares > 0` guard, non-zero owner guard, SPL token account verification, and rent-exempt reserve guard.
   - **Live Solana Mainnet-Beta Program ID**: `5wHkEuLUCebJJ99fTbCqDJsHd6sY2ydfabcUTSb1y8uK` (upgrade authority: `8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui`, settlement mint: `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`)
   - **Live Solana Devnet Program ID (Audited)**: `22fCzmUfZDyEK8rYvAUsvAwdxgbreooZsnUfYLBU4hfh`
2. `contracts-solana/spl-union/` — Token-2022 Transfer-Hook multi-token SPL splitter (`sBPFv3`), upgraded with checked **`u128` ceiling-accounted RPS** (FTDP-H3), TransferHook authority & fixed-supply enforcement, griefing-proof late genesis `register`, user-funded BalanceInfo (FTDP-H4), live `mint.supply` burn reconciliation, self-signed withdraw (FTDP-L2), and delegated Token-2022 transfer support (FTDP-L3).
   - **Live Solana Mainnet-Beta Program ID**: `7SnCic1zDU5M7a4GvYTNHjZH7y4ykbrRknLC5nRmyFsw` (upgrade authority: `8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui`)
   - **Live Solana Devnet Program ID (Audited)**: `9xy7QDAj6mb7HNJScUhuFFGiiy5sEkiLXapXsX4bn3ue`

### Verified Live Solana Devnet E2E Scripts (`contracts-solana/scripts/`)
- **Admin USDC Union (`test-devnet-e2e.mjs`)**: Defaults to `22fCzmUfZDyEK8rYvAUsvAwdxgbreooZsnUfYLBU4hfh` (verifies 6-decimal USDC vault ATAs, FTDP-M1 pre-fund & release, FTDP-L2 unauthorized block, zero retroactive dilution, 0 vault dust).
- **SPL Token-2022 Transfer-Hook Union (`test-devnet-spl-e2e.mjs`)**: Defaults to `9xy7QDAj6mb7HNJScUhuFFGiiy5sEkiLXapXsX4bn3ue` (verifies FTDP-H4 fixed supply / unauthorized init / unregistered recipient / 1-lamport griefing fix, FTDP-L3 delegated transfer, FTDP-L2 self-signed claim, and Token-2022 `BurnChecked` live supply reconciliation).

## 2. Core Security Invariants to Verify

1. **MultiSplitter Solvency**: For every supported token $T$ and every sequence of deposits, share updates, ERC-20 share transfers, and cascading `AutoPullSplitter` withdrawals:
   $$\sum_{i} \text{totalAllotment}(i, T) \le \text{totalReceived}(T)$$
   and no new shareholder can dilute revenue received before their shares were issued.
2. **Recursive AutoPull Atomicity**: Across up to 3 cascading tiers (`Root Union → Tier-2 Union → Tier-3 App Sub-Splitter`), `withdrawAll` pulls upstream funds on demand while preserving `totalReceived` invariance and blocking reentrancy via `ReentrancyGuard`.
3. **EIP-712 Meta-Transaction Safety**: `setSharesMultiMeta`, `setBeneficiaryMeta`, and `ClientConfigManager.setKeyMeta` enforce nonces, deadlines, clone-unique domain separators (`verifyingContract`), and reject replays.
4. **Consent Soundness**: `AccessPermissions.canRead()` returns `true` **only** when the grantee key holds an unexpired `ROLE_READ`, an unexpired grant exists, `(merkleFlags & requiredFlags) == requiredFlags`, and the OpenZeppelin sorted-pair Keccak256 Merkle proof matches `optInMerkleRoots[grantorDeploymentId]`.
5. **Compute-to-Data Escrow Solvency**: Escrowed buyer funds can only transition `OPEN → COMPLETED` (paid to `job.beneficiary` by an authorized worker/admin) or `OPEN → REFUNDED` (reclaimed by `job.buyer` strictly at or after `job.deadline`).
6. **Off-Chain PII Isolation & Wallet Auth (`node/`)**: PII is AES-256-GCM encrypted per `(deploymentId, kmsKeyVersion)` with `deploymentId` AAD, isolated in `FtdpPiiVault`, hard-blocked from DefraDB P2P replication, and stripped from all `anon` and Compute-to-Data responses. Solana Ed25519 wallet authentication (`POST /api/v1/auth/solana/nonce` + `POST /api/v1/auth/solana/verify` in `node/src/solanaAuth.ts`) enforces single-use expiring nonces and standard Ed25519 signature verification before issuing 24h JWT sessions.

## 3. Pre-Audit Internal Security Remediation Log

Before engaging an independent external auditor, an internal line-by-line review of both standalone Solana programs (`contracts-solana/admin-union` and `contracts-solana/spl-union`) identified and patched 5 findings:

| ID | Severity | Location | Finding & Resolution |
| --- | --- | --- | --- |
| **INT-01** | Critical | `spl-union/.../transfer_hook.rs` | `if source_owner == dest_owner` previously skipped hook accounting across *two different* token accounts owned by the same wallet, enabling repeated claims because `BalanceInfo` is keyed by `token_account_key`. Fixed to skip strictly when `source_token.key() == destination_token.key()`, plus added explicit PDA derivation checks on `remaining_accounts[0..4]`. |
| **INT-02** | Critical | `spl-union/.../withdraw.rs` | Missing `owner == token_2022::ID` check on `user_token_account`, missing `token_program == spl_token::ID` CPI check, missing `remaining_accounts.len() >= 3` bounds check, and missing `initial_lamports` rent-exempt reserve guard on SOL withdrawals. All checks added. |
| **INT-03** | High | `spl-union/.../transfer_hook.rs` | `read_verified_token_balance` verified mint/authority bytes without checking SPL Token / Token-2022 program ownership. Added explicit program-owner enforcement. |
| **INT-04** | Medium | `admin-union/.../{add_user,modify_shares,withdraw}.rs` & `spl-union/.../withdraw.rs` | Replaced unchecked `+=` / `-=` arithmetic on `total_shares`, `total_users`, `withdrawn`, and `total_withdrawn` with `checked_add` / `checked_sub`, and required `shares > 0` in `add_user` to prevent double-counting `total_users`. |
| **INT-05** | Low | `admin-union/.../transfer_ownership.rs` | Blocked accidental ownership transfer to `Pubkey::default()`. |

## 4. External Auditor Engagement (RFP Template)

Recommended Solana-specialized auditors: **OtterSec**, **Neodyme**, **Zellic**, **Sec3**, **Halborn**, or a public competitive audit on **Cantina / Code4rena**.

- **Primary Scope (Solana Mainnet-Beta Gate)**: ~520 nSLOC Rust across `contracts-solana/admin-union/` and `contracts-solana/spl-union/` (estimated 1–2 week focused Solana audit).
- **Secondary Scope (Off-Chain Privacy & Optional EVM)**: `node/src/piiCrypto.ts`, `node/src/solanaAuth.ts`, `node/src/domains.ts`, `sdk/scripts/build-snippet.js`, and optional reference EVM suite in `contracts/contracts/`.
- **Ready-to-Send Outreach Summary**:
  > *"We are seeking a focused pre-mainnet security audit of the open-source Fair Trade Data Protocol (`https://github.com/COMMENTZRUS/fair-trade-data-protocol`). Primary mainnet scope is ~520 nSLOC of two Anchor/Solana MultiSplitter Data Union programs (`contracts-solana/admin-union` and `contracts-solana/spl-union`, checked `u128` fixed-point RPS + Token-2022 Transfer Hook), already live and E2E-tested on Solana Devnet. Full scope, invariants, and live Devnet tx proofs are in `docs/SECURITY-AUDIT-BRIEF.md`. Please share timeline and quote."*

## 5. Reproducing Verification Locally & On-Chain

```bash
npm run verify:all
# Live Solana Devnet E2E (uses SOLANA_DEVNET_KEYPAIR_JSON):
node contracts-solana/scripts/test-devnet-e2e.mjs
```
