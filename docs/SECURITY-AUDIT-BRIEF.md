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
1. `contracts-solana/admin-union/` — Admin-controlled O(1) SOL splitter (Anchor 0.30.1), upgraded to checked **`u128` fixed-point `RPS_PRECISION = 1e18`**, rent-exempt reserve guard, and `mut` `sol_token_stats` fix.
   - **Live Solana Devnet Program ID**: `ERFSmNHga5Dn56fVtqrrJ4bF4z9tk8VaY91E8HXeZra8`
2. `contracts-solana/spl-union/` — Token-2022 Transfer-Hook multi-token SPL splitter (Anchor 0.32.1 + on-chain IDL), upgraded to checked **`u128` fixed-point `RPS_PRECISION = 1e18`** with SPL ATA mint/owner verification in both `withdraw.rs` and `transfer_hook.rs`.
   - **Live Solana Devnet Program ID**: `9qYPc7fP7Veb2MRhXTXJo3gDjjG2ZJKGfVbez46eeQFg`

### Verified Live Solana Devnet E2E Evidence (`contracts-solana/scripts/test-devnet-e2e.mjs`)
- **Test Splitter PDA**: `8AcwB21XcmXMaA8AP2GYDH7SfU8os93pWHqPWhzrundQ` (GitHub Actions run `46167897535`)
- **Initialize**: `https://solscan.io/tx/5w9XxeAYMnbKcZnszVac99S6Yt3bhvjHvU55QoZg4DsR16mdiE88L6YptArWkiYK2SD1NPhfgQWDmXuCdbY3QWBR?cluster=devnet`
- **Deposit 1 (0.05 SOL)**: `https://solscan.io/tx/2eW57ciHcv8tsjFgMTzN3s2kuq5M6mNQ9btVunY21BbeQ61PPQ4hGs68iQsetnrP3t1mDwY12ANCcaAmJJnv9F3k?cluster=devnet`
- **Late Joiner Carol Added (1000 shares) & Zero Retroactive Claim Proof (`0` lamports)**: `https://solscan.io/tx/D1T5o3769LhgFWJbMLBwmrSwqcmjS6TTt8BCeWy7UWocsSCT5ShojBvwZ5mex8nPecLhq51bH1ooJkD78JfKb8a?cluster=devnet`
- **Alice Stream 1 Claim (0.03 SOL)**: `https://solscan.io/tx/2e3XhAQbFn2VoBF4rU3cxD1JBemk2ubwcFixvzvHMwo4FtRb44FzLKkuWmT8g91SDEGegnu33rWCE4NCZqskkj7Y?cluster=devnet`
- **Bob Stream 1 Claim (0.02 SOL)**: `https://solscan.io/tx/4ATHtR6djsPek2gDL2RcvJNxgwAJojDHHGgtBRwaebFRcjVdT3YNHqnyD3gNBJ5i7CRq35eSsDRJuzbeckdZSV2p?cluster=devnet`
- **Stream 2 (0.04 SOL) Carol Claim (0.02 SOL; exact totals 42M / 28M / 20M lamports, 0 dust, exact `1,788,160` rent-exempt reserve preserved)**: `https://solscan.io/tx/2W6sSkjp6qAnhFh9jretA5mcEHr9tZMMfR1SsDUU2T2YcFaW8cUmF6AECWK6Ba4KT7pJXKPgSW2tGSGkNotQ99dm?cluster=devnet`

## 2. Core Security Invariants to Verify

1. **MultiSplitter Solvency**: For every supported token $T$ and every sequence of deposits, share updates, ERC-20 share transfers, and cascading `AutoPullSplitter` withdrawals:
   $$\sum_{i} \text{totalAllotment}(i, T) \le \text{totalReceived}(T)$$
   and no new shareholder can dilute revenue received before their shares were issued.
2. **Recursive AutoPull Atomicity**: Across up to 3 cascading tiers (`Root Union → Tier-2 Union → Tier-3 App Sub-Splitter`), `withdrawAll` pulls upstream funds on demand while preserving `totalReceived` invariance and blocking reentrancy via `ReentrancyGuard`.
3. **EIP-712 Meta-Transaction Safety**: `setSharesMultiMeta`, `setBeneficiaryMeta`, and `ClientConfigManager.setKeyMeta` enforce nonces, deadlines, clone-unique domain separators (`verifyingContract`), and reject replays.
4. **Consent Soundness**: `AccessPermissions.canRead()` returns `true` **only** when the grantee key holds an unexpired `ROLE_READ`, an unexpired grant exists, `(merkleFlags & requiredFlags) == requiredFlags`, and the OpenZeppelin sorted-pair Keccak256 Merkle proof matches `optInMerkleRoots[grantorDeploymentId]`.
5. **Compute-to-Data Escrow Solvency**: Escrowed buyer funds can only transition `OPEN → COMPLETED` (paid to `job.beneficiary` by an authorized worker/admin) or `OPEN → REFUNDED` (reclaimed by `job.buyer` strictly at or after `job.deadline`).
6. **Off-Chain PII Isolation & Wallet Auth (`node/`)**: PII is AES-256-GCM encrypted per `(deploymentId, kmsKeyVersion)` with `deploymentId` AAD, isolated in `FtdpPiiVault`, hard-blocked from DefraDB P2P replication, and stripped from all `anon` and Compute-to-Data responses. Solana Ed25519 wallet authentication (`POST /api/v1/auth/solana/nonce` + `POST /api/v1/auth/solana/verify` in `node/src/solanaAuth.ts`) enforces single-use expiring nonces and standard Ed25519 signature verification before issuing 24h JWT sessions.

## 3. Reproducing Verification Locally & On-Chain

```bash
npm run verify:all
# Live Solana Devnet E2E (uses SOLANA_DEVNET_KEYPAIR_JSON):
node contracts-solana/scripts/test-devnet-e2e.mjs
```
