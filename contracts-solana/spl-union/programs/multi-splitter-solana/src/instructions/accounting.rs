use crate::state::balance_info::*;
use crate::state::token_stats::*;

pub const RPS_PRECISION: u128 = 1_000_000_000_000_000_000;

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
}
