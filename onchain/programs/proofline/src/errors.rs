use anchor_lang::prelude::*;

#[error_code]
pub enum ProoflineError {
    #[msg("PREDICT program account is incorrect")]
    InvalidPredictProgram,
    #[msg("Token metadata program account is incorrect")]
    InvalidMetadataProgram,
    #[msg("A derived PREDICT account does not match its expected address")]
    InvalidPredictPda,
    #[msg("Market name must contain between 1 and 64 UTF-8 bytes")]
    InvalidMarketName,
    #[msg("Market duration must be more than five minutes")]
    InvalidMarketDuration,
    #[msg("Authority funding must be between 0.04 and 0.25 SOL (includes 0.01 SOL settler bounty)")]
    InvalidAuthorityFunding,
    #[msg("Market authority PDA must be an empty system account")]
    InvalidAuthorityAccount,
    #[msg("Approved Switchboard feed ID for this pair has not been pinned in the program before deployment")]
    FeedNotConfigured,
    #[msg("Feed ID does not match the pinned Switchboard feed for this asset pair")]
    InvalidFeedId,
    #[msg("Threshold must be positive")]
    InvalidThreshold,
    #[msg("Target slot must be in the future")]
    InvalidTargetSlot,
    #[msg("Settlement window is invalid or exceeds 2048 slots")]
    InvalidSettlementWindow,
    #[msg("Oracle freshness must be between 1 and 512 slots")]
    InvalidOracleFreshness,
    #[msg("Minimum feed sample policy must be positive")]
    InvalidSamplePolicy,
    #[msg("Market is not ready for settlement")]
    MarketNotReady,
    #[msg("This market has already been settled")]
    AlreadySettled,
    #[msg("Settlement window has expired")]
    SettlementWindowExpired,
    #[msg("Switchboard quote is invalid or cannot be verified")]
    InvalidOracleQuote,
    #[msg("Switchboard quote account does not contain exactly the committed feed")]
    OracleFeedMismatch,
    #[msg("Oracle quote slot is before the target slot")]
    QuoteBeforeTarget,
    #[msg("Oracle quote slot is after the settlement window")]
    QuoteAfterWindow,
    #[msg("Oracle quote is from a future slot")]
    QuoteFromFuture,
    #[msg("Oracle value is invalid")]
    InvalidOracleValue,
    #[msg("Feed sample policy does not meet the committed minimum")]
    InsufficientFeedSamples,
    #[msg("The market account is not owned by the expected PREDICT program")]
    InvalidMarketOwner,
    #[msg("The rule account does not correspond to this market")]
    RuleMarketMismatch,
    #[msg("Only the Proofline controller can sign as this market's authority")]
    AuthorityMismatch,
}
