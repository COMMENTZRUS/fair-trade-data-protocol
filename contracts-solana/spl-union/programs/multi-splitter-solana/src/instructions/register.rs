use anchor_lang::prelude::*;
use anchor_spl::token_2022::spl_token_2022::{
    extension::StateWithExtensions,
    state::Account as Token2022Account,
};
use crate::errors::MultiSplitterErrors;
use crate::state::balance_info::*;
use crate::state::splitter_info::*;
use crate::state::token_stats::*;

/// Computes the initial RPS checkpoint for a newly created `BalanceInfo` PDA.
///
/// Safety invariant (eliminating the 1-lamport registration griefing DoS):
/// 1. `initialize()` requires `mint.mint_authority.is_none()` (no new tokens can be minted).
/// 2. `initialize()` rejects `ConfidentialTransferMint`, and `transfer_hook` requires both
///    source and destination `BalanceInfo` PDAs to already exist (`AccountNotRegistered`) for
///    every non-self transfer (including delegated transfers).
/// 3. `BalanceInfo` PDAs are permanent (never closed), so `CloseAccount` + re-creation of the
///    same token account pubkey hits `!bal.accrual.is_empty()` and is a no-op.
/// 4. Native Token-2022 burns can only decrease balance (`b_now <= b_genesis`), never increase it.
///
/// Therefore, any unregistered Token-2022 account with `current_balance > 0` after `initialize()`
/// MUST be a genesis holder who has continuously held at least `current_balance` shares since
/// `initialize()` (`RPS = 0`) and has never claimed. Initializing it at checkpoint `0` lets late
/// genesis holders register even after 1-lamport dust or full revenue streams arrive, preserves
/// 100% of their rightful rewards without trapping funds, and maintains strict solvency.
///
/// Conversely, any unregistered account with `current_balance == 0` starts at `last_recorded_rps`
/// (and its first incoming transfer checkpoints `dest_old_shares = 0` at live RPS), preventing
/// any backdated claim on historical revenue.
pub fn compute_initial_registration_rps(
    current_balance: u64,
    last_recorded_rps: &[u128],
) -> Vec<u128> {
    if current_balance > 0 {
        vec![0u128; last_recorded_rps.len()]
    } else {
        last_recorded_rps.to_vec()
    }
}

pub fn register(ctx: Context<Register>, token_account: Pubkey) -> Result<()> {
    // Verify share_token_account matches instruction arg, is owned by Token-2022, and holds splitter's mint
    require_keys_eq!(
        ctx.accounts.share_token_account.key(),
        token_account,
        MultiSplitterErrors::InvalidPda
    );
    require_keys_eq!(
        *ctx.accounts.share_token_account.owner,
        anchor_spl::token_2022::ID,
        MultiSplitterErrors::InvalidAccountOwner
    );
    let token_data = ctx.accounts.share_token_account.try_borrow_data()?;
    let unpacked = StateWithExtensions::<Token2022Account>::unpack(&token_data)?;
    require_keys_eq!(
        unpacked.base.mint,
        ctx.accounts.splitter_info.mint,
        MultiSplitterErrors::MintMismatch
    );
    let current_balance = unpacked.base.amount;
    drop(token_data);

    let bal = &mut ctx.accounts.balance_info;
    // Initialize Vecs if newly created (init_if_needed leaves them empty; subsequent calls are no-ops)
    if bal.accrual.is_empty() {
        let stats = &ctx.accounts.token_stats;
        let n = ctx.accounts.splitter_info.split_mints.len();

        bal.accrual = vec![0u64; n];
        bal.withdrawn = vec![0u64; n];
        bal.rps_at_last_share_change =
            compute_initial_registration_rps(current_balance, &stats.last_recorded_rps);
    }
    msg!("Registered balance_info {}", bal.key());
    Ok(())
}

#[derive(Accounts)]
#[instruction(token_account: Pubkey)]
pub struct Register<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    pub splitter_info: Account<'info, SplitterInfo>,

    #[account(
        seeds = [splitter_info.key().as_ref(), b"SOL"],
        bump,
    )]
    pub token_stats: Account<'info, TokenStats>,

    /// CHECK: Verified in handler to be Token-2022 token account matching `token_account` and `splitter_info.mint`
    pub share_token_account: AccountInfo<'info>,

    #[account(
        init_if_needed,
        seeds = [splitter_info.key().as_ref(), token_account.as_ref(), b"SOL"],
        bump,
        payer = payer,
        space = BalanceInfo::space(splitter_info.split_mints.len()),
    )]
    pub balance_info: Account<'info, BalanceInfo>,

    pub system_program: Program<'info, System>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::instructions::accounting::{
        available_allotment_at, save_accrual_at, save_rps_at, RPS_PRECISION,
    };

    #[test]
    fn late_genesis_holder_survives_1_lamport_griefing_and_claims_exact_share() {
        // Genesis: supply = 100 (Alice = 60, Bob = 40). Mint authority revoked.
        let supply = 100u64;
        let mut stats = TokenStats {
            last_recorded_total_received: vec![0],
            total_withdrawn: vec![0],
            last_recorded_rps: vec![0],
        };

        // 1. Attacker immediately sends 1 lamport + Stream 1 (19_999_999) = 20_000_000 BEFORE Bob registers.
        //    Alice registers first and withdraws her 60% (12_000_000), advancing last_recorded_rps > 0!
        let mut alice_bal = BalanceInfo {
            accrual: vec![0],
            withdrawn: vec![0],
            rps_at_last_share_change: compute_initial_registration_rps(60, &stats.last_recorded_rps),
        };
        assert_eq!(alice_bal.rps_at_last_share_change, vec![0]);

        save_rps_at(0, 20_000_000, 0, supply, &mut stats);
        save_accrual_at(0, 60, &stats, &mut alice_bal);
        let alice_payout = alice_bal.accrual[0] - alice_bal.withdrawn[0];
        assert_eq!(alice_payout, 12_000_000);
        alice_bal.withdrawn[0] += alice_payout;
        stats.total_withdrawn[0] += alice_payout;
        assert!(stats.last_recorded_rps[0] > 0);

        // 2. Bob (unregistered genesis holder with 40 shares) registers LATE after RPS > 0!
        //    Must start at checkpoint 0 and receive exact 40% (8_000_000), zero trapped funds!
        let mut bob_bal = BalanceInfo {
            accrual: vec![0],
            withdrawn: vec![0],
            rps_at_last_share_change: compute_initial_registration_rps(40, &stats.last_recorded_rps),
        };
        assert_eq!(bob_bal.rps_at_last_share_change, vec![0]);

        let remaining_vault = 20_000_000 - stats.total_withdrawn[0];
        save_rps_at(0, remaining_vault, 0, supply, &mut stats);
        save_accrual_at(0, 40, &stats, &mut bob_bal);
        let bob_payout = bob_bal.accrual[0] - bob_bal.withdrawn[0];
        assert_eq!(bob_payout, 8_000_000);
        assert_eq!(alice_payout + bob_payout, 20_000_000);

        // 3. Zero-balance newcomer Carol registers LATE -> starts at current last_recorded_rps (no backdating!)
        let carol_bal = BalanceInfo {
            accrual: vec![0],
            withdrawn: vec![0],
            rps_at_last_share_change: compute_initial_registration_rps(0, &stats.last_recorded_rps),
        };
        assert_eq!(carol_bal.rps_at_last_share_change, stats.last_recorded_rps);
        assert_eq!(
            available_allotment_at(0, 0, remaining_vault - bob_payout, 0, supply, &stats, &carol_bal),
            0
        );
        // Even if RPS is checked at 200_000 * RPS_PRECISION, Carol starts synced to it
        assert_eq!(stats.last_recorded_rps[0], 200_000u128 * RPS_PRECISION);
    }
}
