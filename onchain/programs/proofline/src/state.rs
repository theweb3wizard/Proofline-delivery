use anchor_lang::prelude::*;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum ComparisonOperator {
    GreaterThanOrEqual,
    LessThanOrEqual,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum AssetPair {
    SolUsd,
    BtcUsd,
    EthUsd,
}

#[account]
pub struct ResolutionRule {
    pub market: Pubkey,
    pub creator: Pubkey,
    pub market_id: u64,
    pub pair: AssetPair,
    pub feed_id: [u8; 32],
    /// USD threshold scaled by 1e8.
    pub threshold_e8: u64,
    pub comparison: ComparisonOperator,
    pub market_end_ts: i64,
    /// First signed oracle slot eligible to determine the market.
    pub target_slot: u64,
    /// Last signed oracle slot eligible to determine the market (includes fallback window).
    pub max_settlement_slot: u64,
    /// Maximum age of the Switchboard signed quote, measured in slots.
    pub max_age_slots: u16,
    /// Minimum oracle sample policy carried by the configured Switchboard feed.
    pub min_feed_samples: u8,
    /// Hash of the immutable rule fields, for compact receipts and indexing.
    pub rule_hash: [u8; 32],
    pub settled: bool,
    pub settled_value_e8: u64,
    pub settled_slot: u64,
    pub settled_at: i64,
    /// 1 = YES, 2 = NO; 0 means unresolved.
    pub winning_side: u8,
    pub settled_by: Pubkey,
    pub authority_bump: u8,
    pub bump: u8,
}

impl ResolutionRule {
    pub const SEED: &'static [u8] = b"rule";
    pub const LEN: usize = 8  // discriminator
        + 32 // market
        + 32 // creator
        + 8  // market_id
        + 1  // pair enum
        + 32 // feed_id
        + 8  // threshold_e8
        + 1  // comparison enum
        + 8  // market_end_ts
        + 8  // target_slot
        + 8  // max_settlement_slot
        + 2  // max_age_slots
        + 1  // min_feed_samples
        + 32 // rule_hash
        + 1  // settled
        + 8  // settled_value_e8
        + 8  // settled_slot
        + 8  // settled_at
        + 1  // winning_side
        + 32 // settled_by
        + 1  // authority_bump
        + 1; // bump
}
