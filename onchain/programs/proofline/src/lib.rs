#![allow(unexpected_cfgs)]

use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    hash::{hash, hashv},
    instruction::{AccountMeta, Instruction},
    program::{invoke, invoke_signed},
    system_instruction,
};
use anchor_spl::token::{Mint, Token};
use pyth_solana_receiver_sdk::price_update::PriceUpdateV2;

mod errors;
mod state;

pub use errors::ProoflineError;
pub use state::{AssetPair, ComparisonOperator, ResolutionRule};

declare_id!("Fi6Q6QoKgYscoUnxXXeo8R1hcHYmXVaBuAKV9jBtyap7");

/// PREDICT's public devnet pm-AMM deployment. The market engine is used
/// unmodified; Proofline owns each created market's authority PDA.
pub const PREDICT_PROGRAM_ID: Pubkey = pubkey!("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
pub const TOKEN_METADATA_PROGRAM_ID: Pubkey = pubkey!("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
/// Minimum rent buffer: PREDICT Market (443B) + 2 Mints + Vault + 2 Metadata (~0.0202 SOL)
/// plus the 0.01 SOL permissionless settler bounty.
pub const MIN_AUTHORITY_FUNDING: u64 = 40_000_000; // 0.04 SOL
pub const MAX_AUTHORITY_FUNDING: u64 = 250_000_000; // 0.25 SOL
pub const SETTLER_BOUNTY_LAMPORTS: u64 = 10_000_000; // 0.01 SOL paid to first valid settler
/// Tight primary observation window (~25 seconds) to prevent cherry-picking.
pub const PRIMARY_WINDOW_SLOTS: u64 = 64;
/// Maximum total settlement window (~13.5 minutes) so congestion never strands user funds.
pub const MAX_SETTLEMENT_WINDOW_SLOTS: u64 = 2048;
pub const MAX_MARKET_DURATION_SECS: i64 = 50 * 365 * 24 * 60 * 60;

/// Pinned Pyth Network price feed IDs (SOL/USD, BTC/USD, ETH/USD).
pub const APPROVED_SOL_USD_FEED_ID: [u8; 32] = [
    0xef, 0x0d, 0x8b, 0x6f, 0xda, 0x2c, 0xeb, 0xa4, 0x1d, 0xa1, 0x5d, 0x40, 0x95, 0xd1, 0xda, 0x39,
    0x2a, 0x0d, 0x2f, 0x8e, 0xd0, 0xc6, 0xc7, 0xbc, 0x0f, 0x4c, 0xfa, 0xc8, 0xc2, 0x80, 0xb5, 0x6d,
];
pub const APPROVED_BTC_USD_FEED_ID: [u8; 32] = [
    0xe6, 0x2d, 0xf6, 0xc8, 0xb4, 0xa8, 0x5f, 0xe1, 0xa6, 0x7d, 0xb4, 0x4d, 0xc1, 0x2d, 0xe5, 0xdb,
    0x33, 0x0f, 0x7a, 0xc6, 0x6b, 0x72, 0xdc, 0x65, 0x8a, 0xfe, 0xdf, 0x0f, 0x4a, 0x41, 0x5b, 0x43,
];
pub const APPROVED_ETH_USD_FEED_ID: [u8; 32] = [
    0xff, 0x61, 0x49, 0x1a, 0x93, 0x11, 0x12, 0xdd, 0xf1, 0xbd, 0x81, 0x47, 0xcd, 0x1b, 0x64, 0x13,
    0x75, 0xf7, 0x9f, 0x58, 0x25, 0x12, 0x6d, 0x66, 0x54, 0x80, 0x87, 0x46, 0x34, 0xfd, 0x0a, 0xce,
];

pub fn approved_feed_for_pair(pair: AssetPair) -> [u8; 32] {
    match pair {
        AssetPair::SolUsd => APPROVED_SOL_USD_FEED_ID,
        AssetPair::BtcUsd => APPROVED_BTC_USD_FEED_ID,
        AssetPair::EthUsd => APPROVED_ETH_USD_FEED_ID,
    }
}

#[program]
pub mod proofline {
    use super::*;

    /// Create a PREDICT market with a per-market Proofline PDA as its authority.
    /// The creator funds the PDA's PREDICT account-creation costs + settler bounty,
    /// but does not become the market resolver. Resolution rules are stored in a
    /// separate write-once PDA and have no update instruction.
    #[allow(clippy::too_many_arguments)]
    pub fn create_market(
        ctx: Context<CreateMarket>,
        market_id: u64,
        end_ts: i64,
        name: String,
        pair: AssetPair,
        feed_id: [u8; 32],
        threshold_e8: u64,
        comparison: ComparisonOperator,
        target_slot: u64,
        max_settlement_slot: u64,
        max_age_slots: u16,
        min_feed_samples: u8,
        authority_funding_lamports: u64,
    ) -> Result<()> {
        let clock = Clock::get()?;
        require!(
            ctx.accounts.predict_program.key() == PREDICT_PROGRAM_ID,
            ProoflineError::InvalidPredictProgram
        );
        require!(
            ctx.accounts.token_metadata_program.key() == TOKEN_METADATA_PROGRAM_ID,
            ProoflineError::InvalidMetadataProgram
        );
        require!(
            ctx.accounts.predict_program.executable,
            ProoflineError::InvalidPredictProgram
        );
        require!(
            ctx.accounts.token_metadata_program.executable,
            ProoflineError::InvalidMetadataProgram
        );
        require!(
            !name.is_empty() && name.as_bytes().len() <= 64,
            ProoflineError::InvalidMarketName
        );
        // Mirrors the current PREDICT program's five-minute minimum and 50-year maximum.
        require!(end_ts > clock.unix_timestamp + 300, ProoflineError::InvalidMarketDuration);
        require!(
            end_ts <= clock.unix_timestamp.saturating_add(MAX_MARKET_DURATION_SECS),
            ProoflineError::InvalidMarketDuration
        );

        let expected_feed = approved_feed_for_pair(pair);
        require!(expected_feed != [0u8; 32], ProoflineError::FeedNotConfigured);
        require!(feed_id == expected_feed, ProoflineError::InvalidFeedId);
        require!(threshold_e8 > 0, ProoflineError::InvalidThreshold);
        require!(target_slot > clock.slot, ProoflineError::InvalidTargetSlot);
        require!(
            max_settlement_slot > target_slot
                && max_settlement_slot - target_slot <= MAX_SETTLEMENT_WINDOW_SLOTS,
            ProoflineError::InvalidSettlementWindow
        );
        require!(max_age_slots > 0 && max_age_slots <= 512, ProoflineError::InvalidOracleFreshness);
        require!(min_feed_samples > 0, ProoflineError::InvalidSamplePolicy);
        require!(
            authority_funding_lamports >= MIN_AUTHORITY_FUNDING
                && authority_funding_lamports <= MAX_AUTHORITY_FUNDING,
            ProoflineError::InvalidAuthorityFunding
        );
        require!(
            ctx.accounts.market_authority.owner == &anchor_lang::system_program::ID
                && ctx.accounts.market_authority.data_is_empty(),
            ProoflineError::InvalidAuthorityAccount
        );

        validate_predict_pdas(&ctx.accounts, market_id)?;

        // The PDA is the PREDICT market's authority AND rent payer.
        invoke(
            &system_instruction::transfer(
                &ctx.accounts.creator.key(),
                &ctx.accounts.market_authority.key(),
                authority_funding_lamports,
            ),
            &[
                ctx.accounts.creator.to_account_info(),
                ctx.accounts.market_authority.to_account_info(),
                ctx.accounts.system_program.to_account_info(),
            ],
        )?;

        let init_ix = build_predict_initialize_market_ix(
            market_id,
            end_ts,
            &name,
            &ctx.accounts,
        );
        let market_id_bytes = market_id.to_le_bytes();
        let authority_bump = [ctx.bumps.market_authority];
        let authority_seeds: &[&[u8]] = &[
            b"market-authority",
            market_id_bytes.as_ref(),
            authority_bump.as_ref(),
        ];
        invoke_signed(
            &init_ix,
            &[
                ctx.accounts.market_authority.to_account_info(),
                ctx.accounts.market.to_account_info(),
                ctx.accounts.collateral_mint.to_account_info(),
                ctx.accounts.yes_mint.to_account_info(),
                ctx.accounts.no_mint.to_account_info(),
                ctx.accounts.market_vault.to_account_info(),
                ctx.accounts.yes_metadata.to_account_info(),
                ctx.accounts.no_metadata.to_account_info(),
                ctx.accounts.token_metadata_program.to_account_info(),
                ctx.accounts.system_program.to_account_info(),
                ctx.accounts.token_program.to_account_info(),
                ctx.accounts.rent.to_account_info(),
                ctx.accounts.predict_program.to_account_info(),
            ],
            &[authority_seeds],
        )?;

        let rule_hash = hashv(&[
            b"PROOFLINE_RULE_V2",
            ctx.accounts.market.key().as_ref(),
            ctx.accounts.creator.key().as_ref(),
            &market_id.to_le_bytes(),
            &[pair_tag(pair)],
            &feed_id,
            &threshold_e8.to_le_bytes(),
            &[comparison_tag(comparison)],
            &end_ts.to_le_bytes(),
            &target_slot.to_le_bytes(),
            &max_settlement_slot.to_le_bytes(),
            &max_age_slots.to_le_bytes(),
            &[min_feed_samples],
        ])
        .to_bytes();

        let rule = &mut ctx.accounts.rule;
        rule.market = ctx.accounts.market.key();
        rule.creator = ctx.accounts.creator.key();
        rule.market_id = market_id;
        rule.pair = pair;
        rule.feed_id = feed_id;
        rule.threshold_e8 = threshold_e8;
        rule.comparison = comparison;
        rule.market_end_ts = end_ts;
        rule.target_slot = target_slot;
        rule.max_settlement_slot = max_settlement_slot;
        rule.max_age_slots = max_age_slots;
        rule.min_feed_samples = min_feed_samples;
        rule.rule_hash = rule_hash;
        rule.settled = false;
        rule.settled_value_e8 = 0;
        rule.settled_slot = 0;
        rule.settled_at = 0;
        rule.winning_side = 0;
        rule.settled_by = Pubkey::default();
        rule.authority_bump = ctx.bumps.market_authority;
        rule.bump = ctx.bumps.rule;

        emit!(ResolutionRuleCommitted {
            market: rule.market,
            creator: rule.creator,
            market_id,
            pair: pair_tag(pair),
            rule_hash,
            feed_id,
            threshold_e8,
            target_slot,
            max_settlement_slot,
            market_authority: ctx.accounts.market_authority.key(),
        });
        Ok(())
    }

    /// Permissionless settlement with a 0.01 SOL keeper bounty.
    /// During the primary window [target_slot, target_slot + PRIMARY_WINDOW_SLOTS],
    /// only quotes signed within that tight window are accepted to prevent cherry-picking.
    /// If the primary window elapses without settlement, the fallback window up to
    /// max_settlement_slot opens so user funds are never stranded.
    pub fn settle_market(ctx: Context<SettleMarket>) -> Result<()> {
        let clock = &ctx.accounts.clock;
        let rule = &mut ctx.accounts.rule;
        require!(!rule.settled, ProoflineError::AlreadySettled);
        require!(clock.unix_timestamp >= rule.market_end_ts, ProoflineError::MarketNotReady);
        require!(clock.slot >= rule.target_slot, ProoflineError::MarketNotReady);
        require!(
            clock.slot <= rule.max_settlement_slot + rule.max_age_slots as u64,
            ProoflineError::SettlementWindowExpired
        );
        require!(
            ctx.accounts.market.owner == &ctx.accounts.predict_program.key(),
            ProoflineError::InvalidMarketOwner
        );
        require_keys_eq!(ctx.accounts.market.key(), rule.market, ProoflineError::RuleMarketMismatch);
        require_keys_eq!(
            ctx.accounts.market_authority.key(),
            market_authority_pda(rule.market_id).0,
            ProoflineError::AuthorityMismatch
        );

        let max_age_secs = ((rule.max_age_slots as u64) * 2).max(180);
        let price_update = &ctx.accounts.price_update;
        let pyth_price = price_update
            .get_price_no_older_than(clock, max_age_secs, &rule.feed_id)
            .map_err(|_| error!(ProoflineError::InvalidOracleQuote))?;
        require!(pyth_price.price > 0, ProoflineError::InvalidOracleValue);

        let exp_diff = 8i32
            .checked_add(pyth_price.exponent)
            .ok_or(ProoflineError::InvalidOracleValue)?;
        let observed_value_e8: i128 = if exp_diff >= 0 {
            let factor = 10i128
                .checked_pow(exp_diff as u32)
                .ok_or(ProoflineError::InvalidOracleValue)?;
            (pyth_price.price as i128)
                .checked_mul(factor)
                .ok_or(ProoflineError::InvalidOracleValue)?
        } else {
            let factor = 10i128
                .checked_pow((-exp_diff) as u32)
                .ok_or(ProoflineError::InvalidOracleValue)?;
            (pyth_price.price as i128) / factor
        };
        require!(
            observed_value_e8 > 0 && observed_value_e8 <= u64::MAX as i128,
            ProoflineError::InvalidOracleValue
        );

        let yes_wins = evaluate_comparison(
            observed_value_e8,
            rule.threshold_e8 as i128,
            rule.comparison,
        );

        let publish_time = pyth_price.publish_time;
        require!(publish_time >= rule.market_end_ts, ProoflineError::QuoteBeforeTarget);
        require!(publish_time <= clock.unix_timestamp, ProoflineError::QuoteFromFuture);

        let signed_slot = price_update.posted_slot;
        require!(signed_slot <= clock.slot, ProoflineError::QuoteFromFuture);

        // Enforce tight primary window while still allowing fallback if missed.
        let primary_end = rule.target_slot.saturating_add(PRIMARY_WINDOW_SLOTS);
        if clock.slot <= primary_end {
            require!(
                publish_time <= rule.market_end_ts.saturating_add(90),
                ProoflineError::QuoteAfterWindow
            );
        }

        let side_byte = if yes_wins { 0u8 } else { 1u8 };
        let resolve_ix = build_predict_resolve_market_ix(
            ctx.accounts.predict_program.key(),
            ctx.accounts.market.key(),
            ctx.accounts.market_authority.key(),
            side_byte,
        );
        let market_id_bytes = rule.market_id.to_le_bytes();
        let authority_bump = [rule.authority_bump];
        let authority_seeds: &[&[u8]] = &[
            b"market-authority",
            market_id_bytes.as_ref(),
            authority_bump.as_ref(),
        ];
        invoke_signed(
            &resolve_ix,
            &[
                ctx.accounts.market_authority.to_account_info(),
                ctx.accounts.market.to_account_info(),
                ctx.accounts.predict_program.to_account_info(),
            ],
            &[authority_seeds],
        )?;

        // Pay the permissionless settler bounty from the authority PDA buffer.
        let available = ctx.accounts.market_authority.lamports();
        let bounty_paid = available.min(SETTLER_BOUNTY_LAMPORTS);
        if bounty_paid > 0 {
            let bounty_ix = system_instruction::transfer(
                &ctx.accounts.market_authority.key(),
                &ctx.accounts.settler.key(),
                bounty_paid,
            );
            invoke_signed(
                &bounty_ix,
                &[
                    ctx.accounts.market_authority.to_account_info(),
                    ctx.accounts.settler.to_account_info(),
                    ctx.accounts.system_program.to_account_info(),
                ],
                &[authority_seeds],
            )?;
        }

        // Return any remaining rent buffer to the creator.
        let remaining = ctx.accounts.market_authority.lamports();
        if remaining > 0 {
            let refund_ix = system_instruction::transfer(
                &ctx.accounts.market_authority.key(),
                &ctx.accounts.creator.key(),
                remaining,
            );
            invoke_signed(
                &refund_ix,
                &[
                    ctx.accounts.market_authority.to_account_info(),
                    ctx.accounts.creator.to_account_info(),
                    ctx.accounts.system_program.to_account_info(),
                ],
                &[authority_seeds],
            )?;
        }

        rule.settled = true;
        rule.settled_value_e8 = observed_value_e8 as u64;
        rule.settled_slot = signed_slot;
        rule.settled_at = clock.unix_timestamp;
        rule.winning_side = if yes_wins { 1 } else { 2 };
        rule.settled_by = ctx.accounts.settler.key();

        emit!(MarketSettled {
            market: rule.market,
            rule_hash: rule.rule_hash,
            feed_id: rule.feed_id,
            threshold_e8: rule.threshold_e8,
            observed_value_e8: rule.settled_value_e8,
            signed_slot,
            settled_at: rule.settled_at,
            winning_side: rule.winning_side,
            settler: rule.settled_by,
            settler_bounty_lamports: bounty_paid,
        });
        Ok(())
    }
}

#[derive(Accounts)]
#[instruction(market_id: u64)]
pub struct CreateMarket<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    /// CHECK: Per-market PDA; remains a zero-data System Program account and
    /// signs PREDICT create/resolve CPIs only through this program.
    #[account(mut, seeds = [b"market-authority", market_id.to_le_bytes().as_ref()], bump)]
    pub market_authority: UncheckedAccount<'info>,
    /// CHECK: PREDICT PDA addresses are checked in validate_predict_pdas.
    #[account(mut)]
    pub market: UncheckedAccount<'info>,
    /// CHECK: PREDICT PDA addresses are checked in validate_predict_pdas.
    #[account(mut)]
    pub yes_mint: UncheckedAccount<'info>,
    /// CHECK: PREDICT PDA addresses are checked in validate_predict_pdas.
    #[account(mut)]
    pub no_mint: UncheckedAccount<'info>,
    /// CHECK: PREDICT PDA addresses are checked in validate_predict_pdas.
    #[account(mut)]
    pub market_vault: UncheckedAccount<'info>,
    /// CHECK: Metaplex metadata PDA is checked in validate_predict_pdas.
    #[account(mut)]
    pub yes_metadata: UncheckedAccount<'info>,
    /// CHECK: Metaplex metadata PDA is checked in validate_predict_pdas.
    #[account(mut)]
    pub no_metadata: UncheckedAccount<'info>,
    pub collateral_mint: Account<'info, Mint>,
    /// CHECK: Exact executable PREDICT program is checked in handler.
    pub predict_program: UncheckedAccount<'info>,
    /// CHECK: Exact executable Metaplex program is checked in handler.
    pub token_metadata_program: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
    #[account(
        init,
        payer = creator,
        space = ResolutionRule::LEN,
        seeds = [ResolutionRule::SEED, market.key().as_ref()],
        bump,
    )]
    pub rule: Account<'info, ResolutionRule>,
}

#[derive(Accounts)]
pub struct SettleMarket<'info> {
    #[account(mut)]
    pub settler: Signer<'info>,
    /// CHECK: PREDICT-owned market; its address is matched to the immutable rule in the handler.
    #[account(mut, owner = PREDICT_PROGRAM_ID)]
    pub market: UncheckedAccount<'info>,
    #[account(
        mut,
        seeds = [ResolutionRule::SEED, market.key().as_ref()],
        bump = rule.bump,
    )]
    pub rule: Account<'info, ResolutionRule>,
    /// CHECK: Must be the creator recorded in the immutable rule; receives
    /// unused account-creation funding only after settlement.
    #[account(mut, address = rule.creator)]
    pub creator: UncheckedAccount<'info>,
    /// CHECK: Derived from the market ID recorded in the already-validated rule.
    #[account(mut, seeds = [b"market-authority", rule.market_id.to_le_bytes().as_ref()], bump = rule.authority_bump)]
    pub market_authority: UncheckedAccount<'info>,
    /// CHECK: Exact executable PREDICT program is checked in handler.
    #[account(address = PREDICT_PROGRAM_ID, executable)]
    pub predict_program: UncheckedAccount<'info>,
    pub price_update: Account<'info, PriceUpdateV2>,
    pub clock: Sysvar<'info, Clock>,
    pub system_program: Program<'info, System>,
}

#[event]
pub struct ResolutionRuleCommitted {
    pub market: Pubkey,
    pub creator: Pubkey,
    pub market_id: u64,
    pub pair: u8,
    pub rule_hash: [u8; 32],
    pub feed_id: [u8; 32],
    pub threshold_e8: u64,
    pub target_slot: u64,
    pub max_settlement_slot: u64,
    pub market_authority: Pubkey,
}

#[event]
pub struct MarketSettled {
    pub market: Pubkey,
    pub rule_hash: [u8; 32],
    pub feed_id: [u8; 32],
    pub threshold_e8: u64,
    pub observed_value_e8: u64,
    pub signed_slot: u64,
    pub settled_at: i64,
    /// 1 = YES, 2 = NO.
    pub winning_side: u8,
    pub settler: Pubkey,
    pub settler_bounty_lamports: u64,
}

fn comparison_tag(comparison: ComparisonOperator) -> u8 {
    match comparison {
        ComparisonOperator::GreaterThanOrEqual => 0,
        ComparisonOperator::LessThanOrEqual => 1,
    }
}

fn pair_tag(pair: AssetPair) -> u8 {
    match pair {
        AssetPair::SolUsd => 0,
        AssetPair::BtcUsd => 1,
        AssetPair::EthUsd => 2,
    }
}

/// Integer-only comparator shared by the on-chain settlement path and unit tests.
fn evaluate_comparison(
    observed_value_e18: i128,
    threshold_e18: i128,
    comparison: ComparisonOperator,
) -> bool {
    match comparison {
        ComparisonOperator::GreaterThanOrEqual => observed_value_e18 >= threshold_e18,
        ComparisonOperator::LessThanOrEqual => observed_value_e18 <= threshold_e18,
    }
}

fn market_authority_pda(market_id: u64) -> (Pubkey, u8) {
    Pubkey::find_program_address(
        &[b"market-authority", market_id.to_le_bytes().as_ref()],
        &crate::ID,
    )
}

fn validate_predict_pdas(accounts: &CreateMarket, market_id: u64) -> Result<()> {
    let predict_id = PREDICT_PROGRAM_ID;
    let market_id_bytes = market_id.to_le_bytes();
    let expected_market = Pubkey::find_program_address(
        &[b"market", market_id_bytes.as_ref()],
        &predict_id,
    ).0;
    let expected_yes = Pubkey::find_program_address(
        &[b"yes_mint", accounts.market.key().as_ref()],
        &predict_id,
    ).0;
    let expected_no = Pubkey::find_program_address(
        &[b"no_mint", accounts.market.key().as_ref()],
        &predict_id,
    ).0;
    let expected_vault = Pubkey::find_program_address(
        &[b"vault", accounts.market.key().as_ref()],
        &predict_id,
    ).0;
    let metadata_program = TOKEN_METADATA_PROGRAM_ID;
    let expected_yes_metadata = Pubkey::find_program_address(
        &[b"metadata", metadata_program.as_ref(), accounts.yes_mint.key().as_ref()],
        &metadata_program,
    ).0;
    let expected_no_metadata = Pubkey::find_program_address(
        &[b"metadata", metadata_program.as_ref(), accounts.no_mint.key().as_ref()],
        &metadata_program,
    ).0;

    require_keys_eq!(accounts.market.key(), expected_market, ProoflineError::InvalidPredictPda);
    require_keys_eq!(accounts.yes_mint.key(), expected_yes, ProoflineError::InvalidPredictPda);
    require_keys_eq!(accounts.no_mint.key(), expected_no, ProoflineError::InvalidPredictPda);
    require_keys_eq!(accounts.market_vault.key(), expected_vault, ProoflineError::InvalidPredictPda);
    require_keys_eq!(accounts.yes_metadata.key(), expected_yes_metadata, ProoflineError::InvalidPredictPda);
    require_keys_eq!(accounts.no_metadata.key(), expected_no_metadata, ProoflineError::InvalidPredictPda);
    Ok(())
}

fn build_predict_initialize_market_ix(
    market_id: u64,
    end_ts: i64,
    name: &str,
    accounts: &CreateMarket,
) -> Instruction {
    let mut data = anchor_discriminator("global:initialize_market").to_vec();
    data.extend_from_slice(&market_id.to_le_bytes());
    data.extend_from_slice(&end_ts.to_le_bytes());
    data.extend_from_slice(&(name.as_bytes().len() as u32).to_le_bytes());
    data.extend_from_slice(name.as_bytes());
    data.extend_from_slice(&5_000u16.to_le_bytes()); // 50/50 opening price.

    Instruction {
        program_id: PREDICT_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(accounts.market_authority.key(), true),
            AccountMeta::new(accounts.market.key(), false),
            AccountMeta::new_readonly(accounts.collateral_mint.key(), false),
            AccountMeta::new(accounts.yes_mint.key(), false),
            AccountMeta::new(accounts.no_mint.key(), false),
            AccountMeta::new(accounts.market_vault.key(), false),
            AccountMeta::new(accounts.yes_metadata.key(), false),
            AccountMeta::new(accounts.no_metadata.key(), false),
            AccountMeta::new_readonly(accounts.token_metadata_program.key(), false),
            AccountMeta::new_readonly(accounts.system_program.key(), false),
            AccountMeta::new_readonly(accounts.token_program.key(), false),
            AccountMeta::new_readonly(accounts.rent.key(), false),
        ],
        data,
    }
}

fn build_predict_resolve_market_ix(
    program_id: Pubkey,
    market: Pubkey,
    authority: Pubkey,
    side: u8,
) -> Instruction {
    let mut data = anchor_discriminator("global:resolve_market").to_vec();
    data.push(side); // PREDICT Side enum Borsh tag: Yes=0, No=1.
    Instruction {
        program_id,
        accounts: vec![
            AccountMeta::new_readonly(authority, true),
            AccountMeta::new(market, false),
        ],
        data,
    }
}

fn anchor_discriminator(name: &str) -> [u8; 8] {
    let digest = hash(name.as_bytes()).to_bytes();
    let mut discriminator = [0u8; 8];
    discriminator.copy_from_slice(&digest[..8]);
    discriminator
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn predict_cpi_discriminators_match_anchor_sha256_convention() {
        assert_eq!(
            anchor_discriminator("global:initialize_market"),
            [35, 35, 189, 193, 155, 48, 170, 203],
        );
        assert_eq!(
            anchor_discriminator("global:resolve_market"),
            [155, 23, 80, 173, 46, 74, 23, 239],
        );
    }

    #[test]
    fn enum_tags_match_borsh_order() {
        assert_eq!(comparison_tag(ComparisonOperator::GreaterThanOrEqual), 0);
        assert_eq!(comparison_tag(ComparisonOperator::LessThanOrEqual), 1);
        assert_eq!(pair_tag(AssetPair::SolUsd), 0);
        assert_eq!(pair_tag(AssetPair::BtcUsd), 1);
        assert_eq!(pair_tag(AssetPair::EthUsd), 2);
    }

    #[test]
    fn settlement_comparison_is_inclusive_and_integer_only() {
        assert!(evaluate_comparison(200_000_000_000, 200_000_000_000, ComparisonOperator::GreaterThanOrEqual));
        assert!(!evaluate_comparison(199_999_999_999, 200_000_000_000, ComparisonOperator::GreaterThanOrEqual));
        assert!(evaluate_comparison(200_000_000_000, 200_000_000_000, ComparisonOperator::LessThanOrEqual));
        assert!(evaluate_comparison(199_999_999_999, 200_000_000_000, ComparisonOperator::LessThanOrEqual));
        assert!(!evaluate_comparison(200_000_000_001, 200_000_000_000, ComparisonOperator::LessThanOrEqual));
    }

    #[test]
    fn resolve_market_cpi_encoding_matches_predict_abi() {
        let market = Pubkey::new_unique();
        let authority = Pubkey::new_unique();

        let ix_yes = build_predict_resolve_market_ix(PREDICT_PROGRAM_ID, market, authority, 0);
        assert_eq!(ix_yes.program_id, PREDICT_PROGRAM_ID);
        assert_eq!(ix_yes.accounts.len(), 2);
        assert_eq!(ix_yes.accounts[0], AccountMeta::new_readonly(authority, true));
        assert_eq!(ix_yes.accounts[1], AccountMeta::new(market, false));
        assert_eq!(&ix_yes.data[..8], &anchor_discriminator("global:resolve_market"));
        assert_eq!(ix_yes.data[8], 0u8); // Side::Yes

        let ix_no = build_predict_resolve_market_ix(PREDICT_PROGRAM_ID, market, authority, 1);
        assert_eq!(ix_no.data[8], 1u8); // Side::No
    }

    #[test]
    fn market_authority_pda_differs_from_arbitrary_creator() {
        let creator = Pubkey::new_unique();
        let (authority, _bump) = market_authority_pda(42);
        assert_ne!(authority, creator);
        assert_ne!(authority, market_authority_pda(43).0);
    }

    #[test]
    fn threshold_e8_fits_in_i128_and_u64() {
        let threshold_e8: u64 = 1_000_000 * 100_000_000; // $1,000,000.00
        assert!(i128::from(threshold_e8) > 0);
    }
}
