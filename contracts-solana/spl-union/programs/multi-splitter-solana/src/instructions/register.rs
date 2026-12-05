use anchor_lang::prelude::*;
use anchor_spl::token_2022::spl_token_2022::{
    extension::StateWithExtensions,
    state::Account as Token2022Account,
};
use crate::errors::MultiSplitterErrors;
use crate::state::balance_info::*;
use crate::state::splitter_info::*;
use crate::state::token_stats::*;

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
    // Initialize Vecs if newly created (init_if_needed leaves them empty)
    if bal.accrual.is_empty() {
        let stats = &ctx.accounts.token_stats;
        let splitter_info = &ctx.accounts.splitter_info;
        let n = splitter_info.split_mints.len();

        // FTDP-H4: Forbid registering a non-zero balance account once any revenue distribution has started
        let revenue_started = stats.last_recorded_rps.iter().any(|&r| r > 0)
            || stats.last_recorded_total_received.iter().any(|&r| r > 0)
            || stats.total_withdrawn.iter().any(|&w| w > 0)
            || splitter_info.get_lamports() > splitter_info.initial_lamports;

        if current_balance > 0 {
            require!(!revenue_started, MultiSplitterErrors::NonZeroBalanceRegistration);
        }

        bal.accrual = vec![0u64; n];
        bal.withdrawn = vec![0u64; n];
        // FTDP-H4: Initialize at current last_recorded_rps so newly registered zero-balance accounts never backdate claims
        bal.rps_at_last_share_change = stats.last_recorded_rps.clone();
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
