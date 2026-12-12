use crate::errors::MultiSplitterErrors;
use crate::state::balance_info::*;
use crate::state::splitter_info::*;
use crate::state::token_stats::*;
use crate::state::user_info::*;
use crate::{available_allotment, read_payout_balance};

use anchor_lang::prelude::*;

// amount 0 means withdraw ALL.
// Supports native USDC / SPL Token payouts (`payout_mint != Pubkey::default()`, passing
// remaining_accounts = [splitter_vault_ata (mut), user_payout_ata (mut), spl_token_program])
// as well as legacy SOL mode (`payout_mint == Pubkey::default()`).

pub fn withdraw<'info>(ctx: Context<'_, '_, 'info, 'info, Withdraw<'info>>, amount: u64) -> Result<()> {
    let current_balance = read_payout_balance(&ctx.accounts.splitter_info, ctx.remaining_accounts)?;
    let balance: u64 = available_allotment(
        current_balance,
        &ctx.accounts.splitter_info,
        &ctx.accounts.user_info,
        &ctx.accounts.sol_token_stats,
        &ctx.accounts.sol_balance_info,
    );

    if amount > balance {
        return err!(MultiSplitterErrors::InsufficientBalance);
    }
    let to_withdraw: u64 = if amount == 0 { balance } else { amount };

    if to_withdraw > 0 {
        let payout_mint = ctx.accounts.splitter_info.payout_mint;
        if payout_mint == Pubkey::default() {
            // Native SOL mode: preserve rent-exempt reserve (`initial_lamports`)
            let from_pubkey = ctx.accounts.splitter_info.to_account_info();
            let to_pubkey = ctx.accounts.user.to_account_info();
            require!(
                from_pubkey.lamports().saturating_sub(to_withdraw) >= ctx.accounts.splitter_info.initial_lamports,
                MultiSplitterErrors::InsufficientBalance
            );
            **from_pubkey.try_borrow_mut_lamports()? -= to_withdraw;
            **to_pubkey.try_borrow_mut_lamports()? += to_withdraw;
        } else {
            // USDC / SPL Token mode: CPI transfer from splitter vault ATA -> user's payout ATA
            // remaining_accounts = [splitter_vault_ata (mut), user_payout_ata (mut), spl_token_program]
            if ctx.remaining_accounts.len() < 3 {
                return Err(ProgramError::NotEnoughAccountKeys.into());
            }
            let splitter_ata = ctx.remaining_accounts[0].clone();
            let user_ata = ctx.remaining_accounts[1].clone();
            let token_program = ctx.remaining_accounts[2].clone();

            require_keys_eq!(
                token_program.key(),
                anchor_spl::token::ID,
                MultiSplitterErrors::InvalidTokenProgram
            );
            require_keys_eq!(
                *splitter_ata.owner,
                anchor_spl::token::ID,
                MultiSplitterErrors::InvalidAccountOwner
            );
            require_keys_eq!(
                *user_ata.owner,
                anchor_spl::token::ID,
                MultiSplitterErrors::InvalidAccountOwner
            );

            // Verify user's destination ATA holds `payout_mint` and belongs to `user`
            {
                let user_ata_data = user_ata.try_borrow_data()?;
                if user_ata_data.len() < 72 {
                    return Err(ProgramError::InvalidAccountData.into());
                }
                let user_ata_mint = Pubkey::try_from(&user_ata_data[0..32]).unwrap();
                let user_ata_owner = Pubkey::try_from(&user_ata_data[32..64]).unwrap();
                require_keys_eq!(user_ata_mint, payout_mint, MultiSplitterErrors::MintMismatch);
                require_keys_eq!(
                    user_ata_owner,
                    ctx.accounts.user.key(),
                    MultiSplitterErrors::TokenAccountOwnerMismatch
                );
            }

            let splitter_id_bytes = ctx.accounts.splitter_info.splitter_id.as_bytes();
            let creator_bytes = ctx.accounts.splitter_info.creator.as_ref();
            let bump = ctx.accounts.splitter_info.bump;
            let signer_seeds: &[&[u8]] = &[splitter_id_bytes, creator_bytes, &[bump]];

            anchor_spl::token::transfer(
                CpiContext::new_with_signer(
                    token_program,
                    anchor_spl::token::Transfer {
                        from: splitter_ata,
                        to: user_ata,
                        authority: ctx.accounts.splitter_info.to_account_info(),
                    },
                    &[signer_seeds],
                ),
                to_withdraw,
            )?;
        }
    }

    ctx.accounts.sol_balance_info.withdrawn = ctx.accounts.sol_balance_info.withdrawn
        .checked_add(to_withdraw)
        .ok_or(MultiSplitterErrors::MathOverflow)?;
    ctx.accounts.sol_token_stats.total_withdrawn = ctx.accounts.sol_token_stats.total_withdrawn
        .checked_add(to_withdraw)
        .ok_or(MultiSplitterErrors::MathOverflow)?;

    Ok(())
}

#[derive(Accounts)]
#[instruction()]
pub struct Withdraw<'info> {
    #[account(constraint = signer.key() == user.key() @ MultiSplitterErrors::Unauthorized)]
    pub signer: Signer<'info>,
    #[account(mut)]
    pub user: SystemAccount<'info>,
    #[account(mut)]
    pub splitter_info: Account<'info, SplitterInfo>,
    //create SOL token splitter record
    #[account(
            mut,
            seeds = [splitter_info.key().as_ref(), user.key().as_ref()],
            bump,
          )]
    pub user_info: Account<'info, UserInfo>,
    #[account(
        mut,
        seeds = [splitter_info.key().as_ref(), user.key().as_ref(), "SOL".as_bytes()],
        bump
      )]
    pub sol_balance_info: Account<'info, BalanceInfo>,
    #[account(
        mut,
        seeds = [splitter_info.key().as_ref(), "SOL".as_bytes()],
        bump
    )]
    pub sol_token_stats: Account<'info, TokenStats>
}
