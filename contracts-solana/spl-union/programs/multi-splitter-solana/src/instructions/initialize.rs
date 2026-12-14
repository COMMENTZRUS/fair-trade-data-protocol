use anchor_lang::prelude::*;
use anchor_spl::{
    token_2022::spl_token_2022::{
        extension::{
            transfer_hook::TransferHook, BaseStateWithExtensions, ExtensionType, StateWithExtensions,
        },
        state::Mint as Token2022Mint,
    },
    token_interface::Mint,
};
use crate::errors::MultiSplitterErrors;
use crate::state::splitter_info::*;
use crate::state::token_stats::*;

/// Verifies that `mint_info` is a Token-2022 mint pointing its TransferHook extension at `program_id`
/// and that `signer` matches the mint's TransferHook authority (preventing permissionless setup squatting).
pub fn verify_transfer_hook_authority(
    mint_info: &AccountInfo,
    signer: &Pubkey,
    program_id: &Pubkey,
) -> Result<()> {
    require_keys_eq!(
        *mint_info.owner,
        anchor_spl::token_2022::ID,
        MultiSplitterErrors::InvalidAccountOwner
    );
    let mint_data = mint_info.try_borrow_data()?;
    let mint_state = StateWithExtensions::<Token2022Mint>::unpack(&mint_data)?;
    // Reject ConfidentialTransferMint: confidential transfers bypass Token-2022 TransferHook
    let ext_types = mint_state.get_extension_types()?;
    require!(
        !ext_types.contains(&ExtensionType::ConfidentialTransferMint),
        MultiSplitterErrors::InvalidMintSupply
    );
    let hook_ext = mint_state
        .get_extension::<TransferHook>()
        .map_err(|_| error!(MultiSplitterErrors::InvalidAccountOwner))?;
    let hook_program = Option::<Pubkey>::from(hook_ext.program_id);
    require!(hook_program == Some(*program_id), MultiSplitterErrors::InvalidTokenProgram);

    let hook_authority = Option::<Pubkey>::from(hook_ext.authority);
    let mint_authority = Option::<Pubkey>::from(mint_state.base.mint_authority);
    let is_authorized = match hook_authority {
        Some(auth) => auth == *signer,
        None => mint_authority == Some(*signer),
    };
    require!(is_authorized, MultiSplitterErrors::Unauthorized);
    Ok(())
}

pub fn initialize(ctx: Context<InitSplitter>, split_mints: Vec<Pubkey>) -> Result<()> {
    // FTDP-H4: prevent setup squatting by enforcing TransferHook authority
    verify_transfer_hook_authority(
        &ctx.accounts.mint.to_account_info(),
        &ctx.accounts.signer.key(),
        ctx.program_id,
    )?;

    // FTDP-H4: reject empty or duplicate split_mints
    let n = split_mints.len();
    require!(n > 0, MultiSplitterErrors::InvalidSplitMints);
    for i in 0..n {
        for j in (i + 1)..n {
            require!(split_mints[i] != split_mints[j], MultiSplitterErrors::InvalidSplitMints);
        }
    }

    // FTDP-H4: enforce non-zero fixed supply (revoked mint_authority) so total_shares cannot go stale
    require!(ctx.accounts.mint.supply > 0, MultiSplitterErrors::InvalidMintSupply);
    require!(ctx.accounts.mint.mint_authority.is_none(), MultiSplitterErrors::InvalidMintSupply);

    ctx.accounts.splitter_info.mint = ctx.accounts.mint.key();
    ctx.accounts.splitter_info.initial_lamports = ctx.accounts.splitter_info.get_lamports();
    ctx.accounts.splitter_info.total_shares = ctx.accounts.mint.supply;
    ctx.accounts.splitter_info.split_mints = split_mints;

    ctx.accounts.token_stats.last_recorded_total_received = vec![0u64; n];
    ctx.accounts.token_stats.total_withdrawn = vec![0u64; n];
    ctx.accounts.token_stats.last_recorded_rps = vec![0u128; n];
    Ok(())
}

#[derive(Accounts)]
#[instruction(split_mints: Vec<Pubkey>)]
pub struct InitSplitter<'info> {
    #[account(mut)]
    pub signer: Signer<'info>,

    pub mint: InterfaceAccount<'info, Mint>,

    #[account(
        init,
        seeds = [b"splitter", mint.key().as_ref()],
        bump,
        payer = signer,
        space = SplitterInfo::space(split_mints.len())
    )]
    pub splitter_info: Account<'info, SplitterInfo>,

    #[account(
        init,
        seeds = [splitter_info.key().as_ref(), b"SOL"],
        bump,
        payer = signer,
        space = TokenStats::space(split_mints.len())
    )]
    pub token_stats: Account<'info, TokenStats>,
    pub system_program: Program<'info, System>,
}
