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
    #[msg("Invalid splitter ID (must be 1..=48 bytes)")]
    InvalidSplitterId,
    #[msg("Invalid token account program owner")]
    InvalidAccountOwner,
    #[msg("Invalid SPL token program")]
    InvalidTokenProgram,
    #[msg("Token account mint mismatch")]
    MintMismatch,
    #[msg("Token account owner mismatch")]
    TokenAccountOwnerMismatch,
}
