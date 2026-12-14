use anchor_lang::prelude::*;
use crate::errors::MultiSplitterErrors;
use crate::state::balance_info::*;
use crate::state::token_stats::*;

pub const RPS_PRECISION: u128 = 1_000_000_000_000_000_000;

/// Verifies an SPL Token account is owned by `anchor_spl::token::ID`, matches `expected_mint`
/// and `expected_owner`, and returns its `u64` token balance.
pub fn read_verified_token_account(
    account: &AccountInfo,
    expected_mint: &Pubkey,
    expected_owner: &Pubkey,
) -> Result<u64> {
    require_keys_eq!(
        *account.owner,
        anchor_spl::token::ID,
        MultiSplitterErrors::InvalidAccountOwner
    );
    let data = account.try_borrow_data()?;
    if data.len() < 72 {
        return Err(ProgramError::InvalidAccountData.into());
    }
    let mint = Pubkey::try_from(&data[0..32]).unwrap();
    let owner = Pubkey::try_from(&data[32..64]).unwrap();
    require_keys_eq!(mint, *expected_mint, MultiSplitterErrors::MintMismatch);
    require_keys_eq!(
        owner,
        *expected_owner,
        MultiSplitterErrors::TokenAccountOwnerMismatch
    );
    Ok(u64::from_le_bytes(data[64..72].try_into().unwrap()))
}

// All functions are index-aware: `i` is the position in the parallel arrays.
// Fixed-point u128 RPS (scaled by 1e18) prevents float precision drift across large SPL supplies.

fn total_received_at(i: usize, balance: u64, initial: u64, token_stats: &TokenStats) -> u64 {
    balance
        .saturating_add(token_stats.total_withdrawn[i])
        .saturating_sub(initial)
}

fn unaccounted_at(i: usize, balance: u64, initial: u64, token_stats: &TokenStats) -> u64 {
    total_received_at(i, balance, initial, token_stats).saturating_sub(token_stats.last_recorded_total_received[i])
}

fn rps_at(i: usize, balance: u64, initial: u64, total_shares: u64, token_stats: &TokenStats) -> u128 {
    if total_shares == 0 {
        return token_stats.last_recorded_rps[i];
    }
    let unaccounted = unaccounted_at(i, balance, initial, token_stats) as u128;
    let delta_rps = unaccounted.saturating_mul(RPS_PRECISION) / (total_shares as u128);
    token_stats.last_recorded_rps[i].saturating_add(delta_rps)
}

pub fn available_allotment_at(
    i: usize,
    shares: u64,
    balance: u64,
    initial: u64,
    total_shares: u64,
    token_stats: &TokenStats,
    balance_info: &BalanceInfo,
) -> u64 {
    let current_rps = rps_at(i, balance, initial, total_shares, token_stats);
    let rps_diff = current_rps.saturating_sub(balance_info.rps_at_last_share_change[i]);
    let unrecorded_u128 = (shares as u128).saturating_mul(rps_diff) / RPS_PRECISION;
    let unrecorded = u64::try_from(unrecorded_u128).unwrap_or(u64::MAX);
    let total = balance_info.accrual[i].saturating_add(unrecorded);
    total.saturating_sub(balance_info.withdrawn[i])
}

pub fn save_rps_at(
    i: usize,
    balance: u64,
    initial: u64,
    total_shares: u64,
    token_stats: &mut TokenStats,
) {
    if total_shares == 0 {
        return;
    }
    let unaccounted = unaccounted_at(i, balance, initial, token_stats);
    if unaccounted == 0 {
        return;
    }
    let ts = total_shares as u128;
    let delta_rps = (unaccounted as u128).saturating_mul(RPS_PRECISION) / ts;
    if delta_rps == 0 {
        return;
    }
    // FTDP-H3: ceiling-accounted receipts preserve strict solvency while carrying sub-unit remainder forward
    let accounted_u128 = delta_rps
        .saturating_mul(ts)
        .saturating_add(RPS_PRECISION - 1)
        / RPS_PRECISION;
    let accounted = u64::try_from(accounted_u128)
        .unwrap_or(unaccounted)
        .min(unaccounted);
    token_stats.last_recorded_total_received[i] = token_stats.last_recorded_total_received[i].saturating_add(accounted);
    token_stats.last_recorded_rps[i] = token_stats.last_recorded_rps[i].saturating_add(delta_rps);
}

/// Call AFTER save_rps_at for the same index — uses last_recorded_rps[i] as current RPS.
pub fn save_accrual_at(
    i: usize,
    shares: u64,
    token_stats: &TokenStats,
    balance_info: &mut BalanceInfo,
) {
    let current_rps = token_stats.last_recorded_rps[i];
    let rps_diff = current_rps.saturating_sub(balance_info.rps_at_last_share_change[i]);
    let unrecorded_u128 = (shares as u128).saturating_mul(rps_diff) / RPS_PRECISION;
    let unrecorded = u64::try_from(unrecorded_u128).unwrap_or(u64::MAX);
    balance_info.accrual[i] = balance_info.accrual[i].saturating_add(unrecorded);
    balance_info.rps_at_last_share_change[i] = current_rps;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ftdp_h3_ceiling_accounted_preserves_remainder_and_solvency() {
        // 1_000_000_000_000_000_000_000 shares (1e21) doesn't fit in u64; use realistic large u64 supply:
        // 10_000_000_000_000_000_000 (1e19, i.e., 10B tokens at 9 decimals) so 1e19 > RPS_PRECISION (1e18).
        let total_shares: u64 = 10_000_000_000_000_000_000;
        let mut stats = TokenStats {
            last_recorded_total_received: vec![0],
            total_withdrawn: vec![0],
            last_recorded_rps: vec![0],
        };

        // Deposit 19 units: delta_rps = floor(19 * 1e18 / 1e19) = 1.
        // Distributed = 1 * 1e19 / 1e18 = 10 units; remainder 9 units MUST NOT be trapped!
        save_rps_at(0, 19, 0, total_shares, &mut stats);
        assert_eq!(stats.last_recorded_rps[0], 1);
        assert_eq!(stats.last_recorded_total_received[0], 10);

        // Repeated save_rps_at with no new deposit is idempotent
        save_rps_at(0, 19, 0, total_shares, &mut stats);
        assert_eq!(stats.last_recorded_rps[0], 1);
        assert_eq!(stats.last_recorded_total_received[0], 10);

        // Deposit 1 more unit (total 20): carried-forward 9 + 1 = 10 -> delta_rps = 1 -> all 20 distributed!
        save_rps_at(0, 20, 0, total_shares, &mut stats);
        assert_eq!(stats.last_recorded_rps[0], 2);
        assert_eq!(stats.last_recorded_total_received[0], 20);
    }

    #[test]
    fn burn_reconciliation_distributes_post_burn_revenue_and_preserves_strict_solvency() {
        // Scenario A: Claim -> Burn -> Post-Burn Revenue -> Re-entry after burn
        // Genesis: Alice = 50, Bob = 25, Carol = 25 (live_supply = 100)
        let mut stats = TokenStats {
            last_recorded_total_received: vec![0],
            total_withdrawn: vec![0],
            last_recorded_rps: vec![0],
        };
        let mut alice = BalanceInfo { accrual: vec![0], withdrawn: vec![0], rps_at_last_share_change: vec![0] };
        let mut bob = BalanceInfo { accrual: vec![0], withdrawn: vec![0], rps_at_last_share_change: vec![0] };
        let mut carol = BalanceInfo { accrual: vec![0], withdrawn: vec![0], rps_at_last_share_change: vec![0] };

        let mut vault: u64 = 100_000_000; // Stream 1: 100M

        // Alice & Bob withdraw Stream 1 (checkpointing BOTH save_rps_at and save_accrual_at!)
        save_rps_at(0, vault, 0, 100, &mut stats);
        save_accrual_at(0, 50, &stats, &mut alice);
        let a1 = alice.accrual[0] - alice.withdrawn[0];
        assert_eq!(a1, 50_000_000);
        alice.withdrawn[0] += a1;
        stats.total_withdrawn[0] += a1;
        vault -= a1;

        save_rps_at(0, vault, 0, 100, &mut stats);
        save_accrual_at(0, 25, &stats, &mut bob);
        let b1 = bob.accrual[0] - bob.withdrawn[0];
        assert_eq!(b1, 25_000_000);
        bob.withdrawn[0] += b1;
        stats.total_withdrawn[0] += b1;
        vault -= b1;

        // Bob burns all 25 shares -> live_supply drops from 100 to 75 (hook does NOT fire!)
        let live_supply = 75u64;

        // Alice tries to re-withdraw immediately -> MUST get 0 (cannot steal Carol's remaining 25M!)
        save_rps_at(0, vault, 0, live_supply, &mut stats);
        save_accrual_at(0, 50, &stats, &mut alice);
        assert_eq!(alice.accrual[0] - alice.withdrawn[0], 0);

        // Carol withdraws her exact 25M from Stream 1 (vault hits 0!)
        save_rps_at(0, vault, 0, live_supply, &mut stats);
        save_accrual_at(0, 25, &stats, &mut carol);
        let c1 = carol.accrual[0] - carol.withdrawn[0];
        assert_eq!(c1, 25_000_000);
        carol.withdrawn[0] += c1;
        stats.total_withdrawn[0] += c1;
        vault -= c1;
        assert_eq!(vault, 0);

        // Stream 2 (75M) arrives AFTER Bob's burn -> split 50/75 (Alice 50M) and 25/75 (Carol 25M), 0 stuck!
        vault += 75_000_000;
        save_rps_at(0, vault, 0, live_supply, &mut stats);
        save_accrual_at(0, 50, &stats, &mut alice);
        let a2 = alice.accrual[0] - alice.withdrawn[0];
        assert_eq!(a2, 50_000_000);
        alice.withdrawn[0] += a2;
        stats.total_withdrawn[0] += a2;
        vault -= a2;

        save_rps_at(0, vault, 0, live_supply, &mut stats);
        save_accrual_at(0, 25, &stats, &mut carol);
        let c2 = carol.accrual[0] - carol.withdrawn[0];
        assert_eq!(c2, 25_000_000);
        carol.withdrawn[0] += c2;
        stats.total_withdrawn[0] += c2;
        vault -= c2;
        assert_eq!(vault, 0);

        // Re-entry after burn: Alice transfers 25 shares to Bob (who previously withdrew 25M & burned to 0)
        save_rps_at(0, vault, 0, live_supply, &mut stats);
        save_accrual_at(0, 50, &stats, &mut alice);
        save_accrual_at(0, 0, &stats, &mut bob);
        // Stream 3 (75M) arrives -> Bob (25/75 = 1/3) MUST receive exact 25M (old withdrawn=25M does NOT eat into it!)
        vault += 75_000_000;
        save_rps_at(0, vault, 0, live_supply, &mut stats);
        save_accrual_at(0, 25, &stats, &mut bob);
        let b3 = bob.accrual[0] - bob.withdrawn[0];
        assert_eq!(b3, 25_000_000);
    }

    #[test]
    fn burn_before_claiming_remains_strictly_solvent_and_distributes_all_future_streams() {
        // Scenario B: Bob burns 25 of 50 shares AFTER Stream 1 was already checkpointed, WITHOUT claiming first.
        // Solvency invariant: sum(claims) <= vault MUST hold; future Stream 2 distributes 100% across live_supply=75.
        let mut stats = TokenStats {
            last_recorded_total_received: vec![0],
            total_withdrawn: vec![0],
            last_recorded_rps: vec![0],
        };
        let mut alice = BalanceInfo { accrual: vec![0], withdrawn: vec![0], rps_at_last_share_change: vec![0] };
        let mut bob = BalanceInfo { accrual: vec![0], withdrawn: vec![0], rps_at_last_share_change: vec![0] };

        let mut vault: u64 = 100_000_000; // Stream 1: 100M (Alice 50, Bob 50)
        // Alice claims 50M (advancing last_recorded_rps to 1M/share across supply=100)
        save_rps_at(0, vault, 0, 100, &mut stats);
        save_accrual_at(0, 50, &stats, &mut alice);
        let a1 = alice.accrual[0] - alice.withdrawn[0];
        assert_eq!(a1, 50_000_000);
        alice.withdrawn[0] += a1;
        stats.total_withdrawn[0] += a1;
        vault -= a1;

        // Bob burns 25 shares BEFORE claiming Stream 1 -> live_supply drops 100 -> 75, Bob now holds 25 shares
        let live_supply = 75u64;

        // Stream 2 (75M) arrives -> split 50/75 (Alice 50M) and 25/75 (Bob 25M)
        vault += 75_000_000;
        save_rps_at(0, vault, 0, live_supply, &mut stats);
        save_accrual_at(0, 50, &stats, &mut alice);
        let a2 = alice.accrual[0] - alice.withdrawn[0];
        assert_eq!(a2, 50_000_000);
        alice.withdrawn[0] += a2;
        stats.total_withdrawn[0] += a2;
        vault -= a2;

        // Bob claims with remaining 25 shares: gets 25M (Stream 1 on surviving 25) + 25M (Stream 2) = 50M
        // Forfeited 25M from his burned pre-claim shares stays safely in vault -> strict solvency (vault == 25M >= 0)!
        save_rps_at(0, vault, 0, live_supply, &mut stats);
        save_accrual_at(0, 25, &stats, &mut bob);
        let b_total = bob.accrual[0] - bob.withdrawn[0];
        assert_eq!(b_total, 50_000_000);
        assert!(b_total <= vault);
        vault -= b_total;
        assert_eq!(vault, 25_000_000); // Exact forfeited pre-burn unclaimed slice; 0 insolvency, 0 post-burn loss
    }
}
