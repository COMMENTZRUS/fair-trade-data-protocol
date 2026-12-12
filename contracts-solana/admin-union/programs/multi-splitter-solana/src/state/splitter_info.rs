use anchor_lang::prelude::*;

// Global state for an admin-controlled O(1) Data Union splitter.
// Supports native USDC / SPL Token payouts (`payout_mint != Pubkey::default()`) as well as legacy SOL (`Pubkey::default()`).
#[account]
#[derive(Default)]
pub struct SplitterInfo {
    pub owner: Pubkey,
    pub creator: Pubkey,
    pub payout_mint: Pubkey,
    pub initial_lamports: u64,
    pub total_users: u64,
    pub total_shares: u64,
    pub bump: u8,
    pub splitter_id: String,
}