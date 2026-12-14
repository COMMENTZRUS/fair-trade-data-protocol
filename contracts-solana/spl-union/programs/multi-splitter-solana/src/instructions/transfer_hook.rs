use anchor_lang::prelude::*;
use anchor_spl::{
    token_2022::spl_token_2022::{
        extension::{
            transfer_hook::TransferHookAccount, BaseStateWithExtensions, StateWithExtensions,
        },
        state::Account as Token2022Account,
    },
    token_interface::{Mint, TokenAccount},
};
use spl_transfer_hook_interface::error::TransferHookError;

use crate::errors::MultiSplitterErrors;
use crate::state::balance_info::*;
use crate::state::splitter_info::*;
use crate::state::token_stats::*;

use super::{save_accrual_at, save_rps_at};

fn check_token_account_is_transferring(account_data: &[u8]) -> Result<()> {
    let token_account = StateWithExtensions::<Token2022Account>::unpack(account_data)?;
    let extension = token_account.get_extension::<TransferHookAccount>()?;
    if bool::from(extension.transferring) {
        Ok(())
    } else {
        Err(Into::<ProgramError>::into(
            TransferHookError::ProgramCalledOutsideOfTransfer,
        ))?
    }
}

/// Read & verify SPL token account balance (checks token program owner, mint & authority match splitter PDA).
fn read_verified_token_balance(
    account_info: &AccountInfo,
    expected_mint: &Pubkey,
    expected_owner: &Pubkey,
) -> Result<u64> {
    if *account_info.owner != anchor_spl::token::ID
        && *account_info.owner != anchor_spl::token_2022::ID
    {
        return err!(MultiSplitterErrors::InvalidAccountOwner);
    }
    let data = account_info.try_borrow_data()?;
    if data.len() < 72 {
        return Err(ProgramError::InvalidAccountData.into());
    }
    let mint = Pubkey::try_from(&data[0..32]).unwrap();
    let owner = Pubkey::try_from(&data[32..64]).unwrap();
    if &mint != expected_mint || &owner != expected_owner {
        return Err(ProgramError::InvalidAccountData.into());
    }
    Ok(u64::from_le_bytes(data[64..72].try_into().unwrap()))
}

pub fn transfer_hook<'info>(ctx: Context<'_, '_, 'info, 'info, TransferHookCtx<'info>>, amount: u64) -> Result<()> {
    check_token_account_is_transferring(
        &ctx.accounts.source_token.to_account_info().try_borrow_data()?,
    )?;
    check_token_account_is_transferring(
        &ctx.accounts
            .destination_token
            .to_account_info()
            .try_borrow_data()?,
    )?;

    // remaining_accounts layout (resolved by Token-2022 from ExtraAccountMetaList):
    // [0] = splitter_info       (index 5)
    // [1] = token_stats         (index 6)
    // [2] = source_balance_info (index 7)
    // [3] = dest_balance_info   (index 8)
    // [4..] = SPL splitter ATAs  (index 9+, one per non-SOL split token, read-only)
    if ctx.remaining_accounts.len() < 4 {
        return Err(ProgramError::NotEnoughAccountKeys.into());
    }

    // Same token-account self-transfer: true no-op.
    // IMPORTANT: Never skip when source_owner == dest_owner across TWO DIFFERENT token accounts,
    // because BalanceInfo PDAs are keyed by token_account_key (skipping would allow double-claiming!).
    let source_token_key = ctx.accounts.source_token.key();
    let dest_token_key = ctx.accounts.destination_token.key();
    if source_token_key == dest_token_key {
        return Ok(());
    }

    // Explicitly verify PDA derivations on remaining_accounts[0..4] (defense-in-depth beyond ExtraAccountMetaList)
    let mint_key = ctx.accounts.mint.key();
    let (expected_splitter, _) = Pubkey::find_program_address(&[b"splitter", mint_key.as_ref()], ctx.program_id);
    require_keys_eq!(ctx.remaining_accounts[0].key(), expected_splitter, MultiSplitterErrors::InvalidPda);

    let (expected_stats, _) = Pubkey::find_program_address(&[expected_splitter.as_ref(), b"SOL"], ctx.program_id);
    require_keys_eq!(ctx.remaining_accounts[1].key(), expected_stats, MultiSplitterErrors::InvalidPda);

    let (expected_src_bal, _) = Pubkey::find_program_address(
        &[expected_splitter.as_ref(), source_token_key.as_ref(), b"SOL"],
        ctx.program_id,
    );
    require_keys_eq!(ctx.remaining_accounts[2].key(), expected_src_bal, MultiSplitterErrors::InvalidPda);

    let (expected_dst_bal, _) = Pubkey::find_program_address(
        &[expected_splitter.as_ref(), dest_token_key.as_ref(), b"SOL"],
        ctx.program_id,
    );
    require_keys_eq!(ctx.remaining_accounts[3].key(), expected_dst_bal, MultiSplitterErrors::InvalidPda);

    // FTDP-H4: Require both sender and receiver BalanceInfo PDAs to be pre-registered via user-funded register()
    require!(
        !ctx.remaining_accounts[2].data_is_empty() && *ctx.remaining_accounts[2].owner == *ctx.program_id,
        MultiSplitterErrors::AccountNotRegistered
    );
    require!(
        !ctx.remaining_accounts[3].data_is_empty() && *ctx.remaining_accounts[3].owner == *ctx.program_id,
        MultiSplitterErrors::AccountNotRegistered
    );

    // Compute old shares from post-transfer token balances
    // The hook fires AFTER the transfer, so:
    //   source_old = source.amount + amount  (source lost `amount`)
    //   dest_old   = dest.amount - amount    (dest gained `amount`)
    let source_token_info = ctx.accounts.source_token.to_account_info();
    let source_data = source_token_info.try_borrow_data()?;
    let source_token_account = StateWithExtensions::<Token2022Account>::unpack(&source_data)?;
    let source_old_shares = source_token_account
        .base
        .amount
        .checked_add(amount)
        .ok_or(MultiSplitterErrors::MathOverflow)?;

    let dest_account_info = ctx.accounts.destination_token.to_account_info();
    let dest_data = dest_account_info.try_borrow_data()?;
    let dest_token_account = StateWithExtensions::<Token2022Account>::unpack(&dest_data)?;
    let dest_old_shares = dest_token_account
        .base
        .amount
        .checked_sub(amount)
        .ok_or(MultiSplitterErrors::MathOverflow)?;

    drop(source_data);
    drop(dest_data);

    // Deserialize remaining_accounts (Token-2022 already verified these match ExtraAccountMetaList)
    let splitter_key = expected_splitter;
    let splitter_info = Account::<SplitterInfo>::try_from(&ctx.remaining_accounts[0])?;
    let num_tokens = splitter_info.split_mints.len();
    let mut token_stats = Account::<TokenStats>::try_from(&ctx.remaining_accounts[1])?;
    let mut source_balance = Account::<BalanceInfo>::try_from(&ctx.remaining_accounts[2])?;
    let mut dest_balance = Account::<BalanceInfo>::try_from(&ctx.remaining_accounts[3])?;

    // Loop over all split tokens: save_rps (using live mint.supply so burns do not strand future rewards)
    // then save_accrual for both source and dest
    let live_supply = ctx.accounts.mint.supply;
    let mut spl_ata_offset: usize = 4; // SPL splitter ATAs start at remaining_accounts[4]
    for i in 0..num_tokens {
        let (balance, initial) = if splitter_info.split_mints[i] == Pubkey::default() {
            // SOL: balance from splitter_info lamports
            (splitter_info.get_lamports(), splitter_info.initial_lamports)
        } else {
            // SPL: bounds-checked & mint/owner verified splitter ATA at remaining_accounts[spl_ata_offset]
            if spl_ata_offset >= ctx.remaining_accounts.len() {
                return Err(ProgramError::NotEnoughAccountKeys.into());
            }
            let bal = read_verified_token_balance(
                &ctx.remaining_accounts[spl_ata_offset],
                &splitter_info.split_mints[i],
                &splitter_key,
            )?;
            spl_ata_offset += 1;
            (bal, 0u64)
        };

        save_rps_at(i, balance, initial, live_supply, &mut token_stats);
        save_accrual_at(i, source_old_shares, &token_stats, &mut source_balance);
        save_accrual_at(i, dest_old_shares, &token_stats, &mut dest_balance);
    }

    // Serialize back
    token_stats.exit(ctx.program_id)?;
    source_balance.exit(ctx.program_id)?;
    dest_balance.exit(ctx.program_id)?;

    Ok(())
}

#[derive(Accounts)]
pub struct TransferHookCtx<'info> {
    // FTDP-L3: Do not enforce token::authority = owner here; Token-2022 passes the delegate pubkey in `owner`
    // for delegated transfers and has already verified owner/delegate authority before invoking this hook.
    #[account(
        token::mint = mint,
    )]
    pub source_token: InterfaceAccount<'info, TokenAccount>,

    pub mint: InterfaceAccount<'info, Mint>,

    #[account(
        token::mint = mint,
    )]
    pub destination_token: InterfaceAccount<'info, TokenAccount>,

    /// CHECK: The source token account owner/delegate (verified by Token-2022)
    pub owner: UncheckedAccount<'info>,

    /// CHECK: The extra account meta list PDA
    #[account(
        seeds = [b"extra-account-metas", mint.key().as_ref()],
        bump,
    )]
    pub extra_account_meta_list: UncheckedAccount<'info>,
}
