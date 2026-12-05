use anchor_lang::error_code;

#[error_code]
pub enum MultiSplitterErrors {
    #[msg("Insufficient balance")]
    InsufficientBalance,
    #[msg("Math overflow")]
    MathOverflow,
    #[msg("Invalid share amount")]
    InvalidShares,
    #[msg("Invalid owner pubkey")]
    InvalidOwner,
    #[msg("Unauthorized")]
    Unauthorized,
    #[msg("No shares to distribute")]
    NoSharesToDistribute,
}
