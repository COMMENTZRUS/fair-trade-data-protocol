use anchor_lang::error_code;

#[error_code]
pub enum MultiSplitterErrors {
    #[msg("Insufficient balance")]
    InsufficientBalance,
    #[msg("Mint mismatch")]
    MintMismatch,
    #[msg("Token account owner mismatch")]
    TokenAccountOwnerMismatch,
    #[msg("Invalid token index")]
    InvalidTokenIndex,
    #[msg("Invalid token program")]
    InvalidTokenProgram,
    #[msg("Invalid account program owner")]
    InvalidAccountOwner,
    #[msg("Invalid PDA derivation")]
    InvalidPda,
    #[msg("Math overflow")]
    MathOverflow,
    #[msg("Unauthorized")]
    Unauthorized,
    #[msg("Invalid or duplicate split mints")]
    InvalidSplitMints,
    #[msg("Share mint must have non-zero fixed supply with revoked mint authority")]
    InvalidMintSupply,
    #[msg("Token account BalanceInfo is not registered")]
    AccountNotRegistered,
    #[msg("Cannot register non-zero balance account after revenue distribution has started")]
    NonZeroBalanceRegistration,
}
