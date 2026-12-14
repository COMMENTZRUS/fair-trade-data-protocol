use crate::errors::MultiSplitterErrors;
use crate::state::balance_info::*;
use crate::state::splitter_info::*;
use crate::state::token_stats::*;
use crate::state::user_info::*;
use anchor_lang::prelude::*;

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

/// Reads the verified net payout balance held by `splitter_info`:
/// - When `payout_mint == Pubkey::default()` (SOL mode): `splitter_info.lamports - initial_lamports`.
/// - When `payout_mint != Pubkey::default()` (USDC / SPL Token mode): verifies `remaining_accounts[0]`
///   is an SPL Token account owned by `anchor_spl::token::ID` with `mint == payout_mint` and `owner == splitter_info`.
pub fn read_payout_balance<'a, 'b>(
    splitter_info: &Account<'a, SplitterInfo>,
    remaining_accounts: &[AccountInfo<'b>],
) -> Result<u64> {
    if splitter_info.payout_mint == Pubkey::default() {
        return Ok(splitter_info
            .get_lamports()
            .saturating_sub(splitter_info.initial_lamports));
    }
    if remaining_accounts.is_empty() {
        return Err(ProgramError::NotEnoughAccountKeys.into());
    }
    read_verified_token_account(
        &remaining_accounts[0],
        &splitter_info.payout_mint,
        &splitter_info.key(),
    )
}

pub fn total_received(current_balance: u64, token_stats: &TokenStats) -> u64 {
    current_balance.saturating_add(token_stats.total_withdrawn)
}

pub fn unaccounted_tokens(current_balance: u64, token_stats: &TokenStats) -> u64 {
    total_received(current_balance, token_stats).saturating_sub(token_stats.last_recorded_total_received)
}

pub fn rps<'info>(
    current_balance: u64,
    splitter_info: &Account<'info, SplitterInfo>,
    token_stats: &TokenStats,
) -> u128 {
    if splitter_info.total_shares == 0 {
        return token_stats.last_recorded_rps;
    }
    let unaccounted = unaccounted_tokens(current_balance, token_stats) as u128;
    let unaccounted_rps = unaccounted
        .saturating_mul(RPS_PRECISION)
        / (splitter_info.total_shares as u128);
    token_stats.last_recorded_rps.saturating_add(unaccounted_rps)
}

pub fn unrecorded_allotment<'info>(
    current_balance: u64,
    splitter_info: &Account<'info, SplitterInfo>,
    user_info: &UserInfo,
    token_stats: &TokenStats,
    balance_info: &BalanceInfo,
) -> u64 {
    if splitter_info.total_shares == 0 || user_info.shares == 0 {
        return 0;
    }
    let delta_rps = rps(current_balance, splitter_info, token_stats).saturating_sub(balance_info.rps_at_last_share_change);
    let earned = (user_info.shares as u128)
        .saturating_mul(delta_rps)
        / RPS_PRECISION;
    u64::try_from(earned).unwrap_or(u64::MAX)
}

pub fn total_allotment<'info>(
    current_balance: u64,
    splitter_info: &Account<'info, SplitterInfo>,
    user_info: &UserInfo,
    token_stats: &TokenStats,
    balance_info: &BalanceInfo,
) -> u64 {
    balance_info
        .accrual
        .saturating_add(unrecorded_allotment(current_balance, splitter_info, user_info, token_stats, balance_info))
}

pub fn available_allotment<'info>(
    current_balance: u64,
    splitter_info: &Account<'info, SplitterInfo>,
    user_info: &UserInfo,
    token_stats: &TokenStats,
    balance_info: &BalanceInfo,
) -> u64 {
    total_allotment(current_balance, splitter_info, user_info, token_stats, balance_info).saturating_sub(balance_info.withdrawn)
}

pub fn save_rps<'info>(
    current_balance: u64,
    splitter_info: &Account<'info, SplitterInfo>,
    token_stats: &mut TokenStats,
) {
    let unaccounted = unaccounted_tokens(current_balance, token_stats);
    if unaccounted == 0 {
        return;
    }
    if splitter_info.total_shares == 0 {
        // FTDP-M1: park pre-existing funds until shareholders exist & owner releases them
        token_stats.unallocated = token_stats.unallocated.saturating_add(unaccounted);
        token_stats.last_recorded_total_received = token_stats
            .last_recorded_total_received
            .saturating_add(unaccounted);
        return;
    }
    let ts = splitter_info.total_shares as u128;
    let delta_rps = (unaccounted as u128)
        .saturating_mul(RPS_PRECISION)
        / ts;
    if delta_rps == 0 {
        return;
    }
    // FTDP-H3: ceiling-accounted receipts ensure strict solvency while carrying sub-unit remainder forward
    let accounted_u128 = delta_rps
        .saturating_mul(ts)
        .saturating_add(RPS_PRECISION - 1)
        / RPS_PRECISION;
    let accounted = u64::try_from(accounted_u128)
        .unwrap_or(unaccounted)
        .min(unaccounted);
    token_stats.last_recorded_total_received = token_stats
        .last_recorded_total_received
        .saturating_add(accounted);
    token_stats.last_recorded_rps = token_stats.last_recorded_rps.saturating_add(delta_rps);
}

pub fn release_unallocated(ctx: Context<ReleaseUnallocated>) -> Result<()> {
    require!(
        ctx.accounts.splitter_info.total_shares > 0,
        MultiSplitterErrors::NoSharesToDistribute
    );
    let current_balance = read_payout_balance(&ctx.accounts.splitter_info, ctx.remaining_accounts)?;
    save_rps(current_balance, &ctx.accounts.splitter_info, &mut ctx.accounts.sol_token_stats);
    let parked = ctx.accounts.sol_token_stats.unallocated;
    if parked > 0 {
        ctx.accounts.sol_token_stats.unallocated = 0;
        ctx.accounts.sol_token_stats.last_recorded_total_received = ctx
            .accounts
            .sol_token_stats
            .last_recorded_total_received
            .saturating_sub(parked);
        save_rps(current_balance, &ctx.accounts.splitter_info, &mut ctx.accounts.sol_token_stats);
    }
    Ok(())
}

#[derive(Accounts)]
pub struct ReleaseUnallocated<'info> {
    pub signer: Signer<'info>,
    #[account(mut, constraint = splitter_info.owner == signer.key() @ MultiSplitterErrors::Unauthorized)]
    pub splitter_info: Account<'info, SplitterInfo>,
    #[account(
        mut,
        seeds = [splitter_info.key().as_ref(), "SOL".as_bytes()],
        bump
    )]
    pub sol_token_stats: Account<'info, TokenStats>,
}

pub fn save_accrual<'info>(
    current_balance: u64,
    splitter_info: &Account<'info, SplitterInfo>,
    user_info: &UserInfo,
    token_stats: &TokenStats,
    balance_info: &mut BalanceInfo,
) {
    balance_info.accrual = balance_info
        .accrual
        .saturating_add(unrecorded_allotment(current_balance, splitter_info, user_info, token_stats, balance_info));
    balance_info.rps_at_last_share_change = rps(current_balance, splitter_info, token_stats);
}

/*
    shares = 0 && increase = false WIPES ALL shares
    shares = 0 && increase = true is NOOP
*/

pub fn modify_shares(
    ctx:  Context<ModifyShares>,
    _shareholder: Pubkey,
    shares: u64
) -> Result<()> {
    let current_balance = read_payout_balance(&ctx.accounts.splitter_info, ctx.remaining_accounts)?;
    save_rps(current_balance, &ctx.accounts.splitter_info, &mut ctx.accounts.sol_token_stats);
    save_accrual(current_balance, &ctx.accounts.splitter_info, &ctx.accounts.user_info, &ctx.accounts.sol_token_stats, &mut ctx.accounts.sol_balance_info);
    if ctx.accounts.user_info.shares == 0 && shares != 0 {
        ctx.accounts.splitter_info.total_users = ctx.accounts.splitter_info.total_users
            .checked_add(1)
            .ok_or(MultiSplitterErrors::MathOverflow)?;
    } else if ctx.accounts.user_info.shares != 0 && shares == 0 {
        ctx.accounts.splitter_info.total_users = ctx.accounts.splitter_info.total_users
            .checked_sub(1)
            .ok_or(MultiSplitterErrors::MathOverflow)?;
    }
    if shares > ctx.accounts.user_info.shares {
        // add shares
        let delta = shares - ctx.accounts.user_info.shares;
        ctx.accounts.splitter_info.total_shares = ctx.accounts.splitter_info.total_shares
            .checked_add(delta)
            .ok_or(MultiSplitterErrors::MathOverflow)?;
    } else {
        let delta = ctx.accounts.user_info.shares - shares;
        ctx.accounts.splitter_info.total_shares = ctx.accounts.splitter_info.total_shares
            .checked_sub(delta)
            .ok_or(MultiSplitterErrors::MathOverflow)?;
    }
    ctx.accounts.user_info.shares = shares;
    Ok(())
}

#[derive(Accounts)]
#[instruction(shareholder: Pubkey)]
pub struct ModifyShares<'info> {
    pub signer: Signer<'info>,
    // onlyOwner
    #[account(mut, constraint = splitter_info.owner == signer.key())]
    pub splitter_info: Account<'info, SplitterInfo>,
    #[account(
            mut,
            seeds = [splitter_info.key().as_ref(), shareholder.key().as_ref()],
            bump
          )]
    pub user_info: Account<'info, UserInfo>,
    #[account(
        mut,
        seeds = [splitter_info.key().as_ref(), shareholder.key().as_ref(), "SOL".as_bytes()],
        bump
      )]
    pub sol_balance_info: Account<'info, BalanceInfo>,
    #[account(
        mut,
        seeds = [splitter_info.key().as_ref(), "SOL".as_bytes()],
        bump
    )]
    pub sol_token_stats: Account<'info, TokenStats>,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn save_rps_pure(total_shares: u64, total_received_val: u64, token_stats: &mut TokenStats) {
        let unaccounted = total_received_val.saturating_sub(token_stats.last_recorded_total_received);
        if unaccounted == 0 {
            return;
        }
        if total_shares == 0 {
            token_stats.unallocated = token_stats.unallocated.saturating_add(unaccounted);
            token_stats.last_recorded_total_received = token_stats
                .last_recorded_total_received
                .saturating_add(unaccounted);
            return;
        }
        let ts = total_shares as u128;
        let delta_rps = (unaccounted as u128).saturating_mul(RPS_PRECISION) / ts;
        if delta_rps == 0 {
            return;
        }
        let accounted_u128 = delta_rps
            .saturating_mul(ts)
            .saturating_add(RPS_PRECISION - 1)
            / RPS_PRECISION;
        let accounted = u64::try_from(accounted_u128)
            .unwrap_or(unaccounted)
            .min(unaccounted);
        token_stats.last_recorded_total_received = token_stats
            .last_recorded_total_received
            .saturating_add(accounted);
        token_stats.last_recorded_rps = token_stats.last_recorded_rps.saturating_add(delta_rps);
    }

    #[test]
    fn ftdp_m1_and_h3_unallocated_parking_and_ceiling_accounting() {
        let mut stats = TokenStats::default();
        // Pre-fund 1_000_000 lamports while total_shares == 0 -> parked in unallocated
        save_rps_pure(0, 1_000_000, &mut stats);
        assert_eq!(stats.unallocated, 1_000_000);
        assert_eq!(stats.last_recorded_total_received, 1_000_000);
        assert_eq!(stats.last_recorded_rps, 0);

        // Member A joins (500) and Member B joins (500) -> neither captures parked funds
        save_rps_pure(500, 1_000_000, &mut stats);
        assert_eq!(stats.last_recorded_rps, 0);

        // Release unallocated across 1000 total shares -> 50/50 split!
        let parked = stats.unallocated;
        stats.unallocated = 0;
        stats.last_recorded_total_received -= parked;
        save_rps_pure(1000, 1_000_000, &mut stats);
        assert_eq!(stats.last_recorded_rps, 1_000u128 * RPS_PRECISION);
        assert_eq!(stats.last_recorded_total_received, 1_000_000);
    }
}
