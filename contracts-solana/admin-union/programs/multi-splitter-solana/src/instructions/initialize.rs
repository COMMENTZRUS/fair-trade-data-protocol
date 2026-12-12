use anchor_lang::prelude::*;
use crate::errors::MultiSplitterErrors;
use crate::state::splitter_info::*;
use crate::state::token_stats::*;

pub fn initialize(ctx: Context<InitSplitter>, splitter_id: String, payout_mint: Pubkey) -> Result<()> {
    require!(
        !splitter_id.is_empty() && splitter_id.len() <= 48,
        MultiSplitterErrors::InvalidSplitterId
    );
    msg!("Initializing FTDP Admin Union: {:?}, payout_mint: {:?}", splitter_id, payout_mint);
    ctx.accounts.splitter_info.owner = ctx.accounts.signer.key();
    ctx.accounts.splitter_info.creator = ctx.accounts.signer.key();
    ctx.accounts.splitter_info.payout_mint = payout_mint;
    ctx.accounts.splitter_info.initial_lamports = ctx.accounts.splitter_info.get_lamports();
    ctx.accounts.splitter_info.total_users = 0;
    ctx.accounts.splitter_info.total_shares = 0;
    ctx.accounts.splitter_info.bump = ctx.bumps.splitter_info;
    ctx.accounts.splitter_info.splitter_id = splitter_id;
    ctx.accounts.sol_token_stats.last_recorded_rps = 0u128;
    ctx.accounts.sol_token_stats.last_recorded_total_received = 0;
    ctx.accounts.sol_token_stats.total_withdrawn = 0;
    ctx.accounts.sol_token_stats.unallocated = 0;

    Ok(())
}

#[derive(Accounts)]
#[instruction(splitter_id : String)]
pub struct InitSplitter<'info> {
    #[account(mut)]
    pub signer: Signer<'info>,

    #[account(
    init,
    seeds = [splitter_id.as_bytes(), signer.key().as_ref()],
    bump,
    payer = signer,
    space = 3*64 + 32
  )]
    pub splitter_info: Account<'info, SplitterInfo>,

    //create SOL token splitter record
    #[account(
    init,
    seeds = [splitter_info.key().as_ref(), "SOL".as_bytes()],
    bump,
    payer = signer,
    space = 3*64
  )]
    pub sol_token_stats: Account<'info, TokenStats>,
    pub system_program: Program<'info, System>,
}
