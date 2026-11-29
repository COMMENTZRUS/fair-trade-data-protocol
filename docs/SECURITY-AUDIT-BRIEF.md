# FTDP Smart Contract & Off-Chain Security Audit Brief

This document prepares the **Fair Trade Data Protocol (`fair-trade-data-protocol`)** codebase for independent external security auditing prior to mainnet fund deployment.

## 1. Scope & Contract Inventory (MIT Licensed)

### EVM Contracts (`contracts/contracts/` — Solidity `^0.8.24`, compiled with `solc 0.8.26`, `viaIR: true`)
1. **Constant-Time MultiSplitter Data Unions (`splitter/`)**:
   - `AbstractSplitter.sol`, `AutoPullSplitter.sol`, `AdminControlledSplitter.sol`, `ERC20SharesSplitter.sol`, `Beneficiary.sol`, `SplitterShare.sol`, `DynamicSplitterShare.sol`, `VotesSplitterShare.sol`
2. **Storage Layer Security & Marketplace (`sls/` & Root)**:
   - `ClientConfigManager.sol`, `AccessPermissions.sol`, `Market.sol`, `DataUnionFactory.sol`
3. **Modular v2 Ecosystem Contracts (`v2/`)**:
   - `FtdToken.sol`, `FtdAccessStaking.sol`, `DataUnionGovernor.sol`, `ComputeToDataEscrow.sol`

### Standalone Solana Anchor Programs (`contracts-solana/`)
1. `contracts-solana/admin-union/` — Admin-controlled O(1) SOL splitter (Anchor 0.30.1), upgraded to checked **`u128` fixed-point `RPS_PRECISION = 1e18`**, checked arithmetic, `shares > 0` guard, non-zero owner guard, rent-exempt reserve guard, and `mut` `sol_token_stats` fix.
   - **Live Solana Mainnet-Beta Program ID**: `4oo3DPXPuCiAYEdwatSFi498G1o2ZBCe1uqJmCSBuGSz` (upgrade authority: `8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui`)
   - **Live Solana Devnet Program ID (Hardened)**: `4bPqi6X1iADz1WwqFXAZyevc543USjE47ujEfRjB43f7`
2. `contracts-solana/spl-union/` — Token-2022 Transfer-Hook multi-token SPL splitter (Anchor 0.32.1 + on-chain IDL), upgraded to checked **`u128` fixed-point `RPS_PRECISION = 1e18`** with Token-2022 account owner enforcement, SPL CPI program enforcement, multi-ATA self-transfer bypass fix, explicit PDA checks, and SOL rent-exempt reserve guard.
   - **Live Solana Mainnet-Beta Program ID**: `412hhEqVzEcx6xhWemRP4TZcaffzensarnnzpCmHXgo9` (on-chain IDL: `Adus2UNX7gxG6r3p1vsM99jFfweGngPBGW8Uyz5sZGkN`, upgrade authority: `8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui`)
   - **Live Solana Devnet Program ID (Hardened)**: `CUD5rXRHyd3t1U5LLMw2v5orcur2i9i9VDi7FmYUw5NF`

### Verified Live Solana Devnet E2E Evidence (`contracts-solana/scripts/test-devnet-e2e.mjs`)
- **Test Splitter PDA**: `DY9u97NSphoAg2QD5dVT8a93H9tTuRJBEMUURUqB9BU6` (GitHub Actions run `46178611515` on hardened `4bPqi6X1iADz1WwqFXAZyevc543USjE47ujEfRjB43f7`)
- **Initialize**: `https://solscan.io/tx/4o71cPBRAYFfWieEDQy3pzyyqXTTnKhdrNFmta6DMjFX6x65HrUMqmPB4mX8t7rGmPTfrdRxviqPHmtT6R3BKbvC?cluster=devnet`
- **Deposit 1 (0.05 SOL)**: `https://solscan.io/tx/2nQNU7UH956b9kK8LYL5t9qCYQr6MAYfwwbL6evX4pHDoxFexeJ9UA88Q1PDwaUZPHiKLrTHMan9p1dB8LsjD4WF?cluster=devnet`
- **Late Joiner Carol Added (1000 shares) & Zero Retroactive Claim Proof (`0` lamports)**: `https://solscan.io/tx/5Cdtd3mb9iShpYGjzrY1jtEiBPkBS1Lh5aMrxV5PsxzGH75upZzjobHTL45ByFNh2yRsqrWFMUC3KfTgx1gJkwkJ?cluster=devnet`
- **Alice Stream 1 Claim (0.03 SOL)**: `https://solscan.io/tx/5HnzEfFKjUc5RwWtG18ZjSVTSz8qa7P9ZksFRjbUbLP5HAL4ArEyTbynZAgXNVVRHkb7r3PNkq1NgJi7SLSdwFis?cluster=devnet`
- **Bob Stream 1 Claim (0.02 SOL)**: `https://solscan.io/tx/58cEj4xGqfyMcJjoZ7YDzREucvv56GD6qXToCH4qgQiSKZLfEvnRjvArAMGLQAEaT8KHgzKDpnq4G8FNw9LMaTmc?cluster=devnet`
- **Stream 2 (0.04 SOL) Carol Claim (0.02 SOL; exact totals 42M / 28M / 20M lamports, 0 dust, exact `1,788,160` rent-exempt reserve preserved)**: `https://solscan.io/tx/65SMETZon4gB6aXBHb6BrqKzqAwQ24spaRuEHEdAn2HLHtE6uRSQTaiD5mVayJzRfG47jd3BJGunxTjbzqthsdnN?cluster=devnet`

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
