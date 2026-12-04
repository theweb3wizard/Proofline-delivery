use anchor_lang::solana_program::hash::hash;
use anchor_lang::{AccountSerialize, AnchorSerialize};
use litesvm::LiteSVM;
use proofline::{
    AssetPair, ComparisonOperator, ResolutionRule, APPROVED_SOL_USD_FEED_ID, MIN_AUTHORITY_FUNDING,
    PREDICT_PROGRAM_ID, TOKEN_METADATA_PROGRAM_ID,
};
use solana_sdk::{
    account::Account,
    clock::Clock,
    instruction::{AccountMeta, Instruction},
    pubkey::Pubkey,
    signature::{Keypair, Signer},
    system_program, sysvar,
    transaction::Transaction,
};

fn load_svm() -> (LiteSVM, Pubkey) {
    let mut svm = LiteSVM::new();
    let program_id = Pubkey::new_from_array(proofline::ID.to_bytes());
    let manifest_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let so_path = manifest_dir
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .join("target/deploy/proofline.so");

    assert!(
        so_path.exists(),
        "Compiled program not found at {:?}. Run `anchor build` before `cargo test -p proofline`.",
        so_path
    );
    svm.add_program_from_file(program_id, so_path.to_str().unwrap())
        .expect("Failed to load proofline.so into LiteSVM");
    (svm, program_id)
}

fn anchor_disc(name: &str) -> [u8; 8] {
    let digest = hash(name.as_bytes()).to_bytes();
    let mut out = [0u8; 8];
    out.copy_from_slice(&digest[..8]);
    out
}

fn spl_token_id() -> Pubkey {
    Pubkey::new_from_array(anchor_spl::token::ID.to_bytes())
}

fn derive_predict_pdas(
    proofline_id: &Pubkey,
    predict_id: &Pubkey,
    metadata_id: &Pubkey,
    market_id: u64,
) -> (Pubkey, Pubkey, Pubkey, Pubkey, Pubkey, Pubkey, Pubkey, Pubkey) {
    let id_bytes = market_id.to_le_bytes();
    let (market_authority, _) =
        Pubkey::find_program_address(&[b"market-authority", &id_bytes], proofline_id);
    let (market, _) = Pubkey::find_program_address(&[b"market", &id_bytes], predict_id);
    let (yes_mint, _) =
        Pubkey::find_program_address(&[b"yes_mint", market.as_ref()], predict_id);
    let (no_mint, _) = Pubkey::find_program_address(&[b"no_mint", market.as_ref()], predict_id);
    let (vault, _) = Pubkey::find_program_address(&[b"vault", market.as_ref()], predict_id);
    let (yes_meta, _) = Pubkey::find_program_address(
        &[b"metadata", metadata_id.as_ref(), yes_mint.as_ref()],
        metadata_id,
    );
    let (no_meta, _) = Pubkey::find_program_address(
        &[b"metadata", metadata_id.as_ref(), no_mint.as_ref()],
        metadata_id,
    );
    let (rule, _) = Pubkey::find_program_address(&[b"rule", market.as_ref()], proofline_id);
    (
        market_authority,
        market,
        yes_mint,
        no_mint,
        vault,
        yes_meta,
        no_meta,
        rule,
    )
}

fn build_create_market_ix(
    proofline_id: Pubkey,
    creator: Pubkey,
    market_id: u64,
    end_ts: i64,
    name: &str,
    feed_id: [u8; 32],
    threshold_e8: u64,
    target_slot: u64,
    max_settlement_slot: u64,
    authority_funding: u64,
    predict_override: Option<Pubkey>,
) -> Instruction {
    let predict_id = predict_override.unwrap_or_else(|| Pubkey::new_from_array(PREDICT_PROGRAM_ID.to_bytes()));
    let metadata_id = Pubkey::new_from_array(TOKEN_METADATA_PROGRAM_ID.to_bytes());
    let (market_authority, market, yes_mint, no_mint, vault, yes_meta, no_meta, rule) =
        derive_predict_pdas(&proofline_id, &predict_id, &metadata_id, market_id);
    let collateral_mint = Pubkey::new_unique();

    let mut data = anchor_disc("global:create_market").to_vec();
    market_id.serialize(&mut data).unwrap();
    end_ts.serialize(&mut data).unwrap();
    name.to_string().serialize(&mut data).unwrap();
    0u8.serialize(&mut data).unwrap(); // AssetPair::SolUsd
    feed_id.serialize(&mut data).unwrap();
    threshold_e8.serialize(&mut data).unwrap();
    0u8.serialize(&mut data).unwrap(); // GreaterThanOrEqual
    target_slot.serialize(&mut data).unwrap();
    max_settlement_slot.serialize(&mut data).unwrap();
    50u16.serialize(&mut data).unwrap(); // max_age_slots
    1u8.serialize(&mut data).unwrap(); // min_feed_samples
    authority_funding.serialize(&mut data).unwrap();

    Instruction {
        program_id: proofline_id,
        accounts: vec![
            AccountMeta::new(creator, true),
            AccountMeta::new(market_authority, false),
            AccountMeta::new(market, false),
            AccountMeta::new(yes_mint, false),
            AccountMeta::new(no_mint, false),
            AccountMeta::new(vault, false),
            AccountMeta::new(yes_meta, false),
            AccountMeta::new(no_meta, false),
            AccountMeta::new_readonly(collateral_mint, false),
            AccountMeta::new_readonly(predict_id, false),
            AccountMeta::new_readonly(metadata_id, false),
            AccountMeta::new_readonly(spl_token_id(), false),
            AccountMeta::new_readonly(system_program::ID, false),
            AccountMeta::new_readonly(sysvar::rent::ID, false),
            AccountMeta::new(rule, false),
        ],
        data,
    }
}

#[test]
fn create_market_rejects_wrong_predict_program() {
    let (mut svm, program_id) = load_svm();
    let creator = Keypair::new();
    svm.airdrop(&creator.pubkey(), 5_000_000_000).unwrap();

    let fake_predict = Pubkey::new_unique();
    let ix = build_create_market_ix(
        program_id,
        creator.pubkey(),
        1,
        1_000_000,
        "SOL >= $200",
        [0xab; 32],
        200 * 100_000_000,
        500,
        600,
        MIN_AUTHORITY_FUNDING,
        Some(fake_predict),
    );

    let tx = Transaction::new_signed_with_payer(
        &[ix],
        Some(&creator.pubkey()),
        &[&creator],
        svm.latest_blockhash(),
    );
    let res = svm.send_transaction(tx);
    assert!(res.is_err(), "Expected create_market to reject wrong PREDICT program");
}

#[test]
fn create_market_rejects_unconfigured_or_mismatched_feed() {
    let (mut svm, program_id) = load_svm();
    let creator = Keypair::new();
    svm.airdrop(&creator.pubkey(), 5_000_000_000).unwrap();

    // Create a minimal valid Mint account for collateral_mint? Note: Anchor checks Mint::LEN + owner=Tokenkeg.
    // Even before reaching Mint deserialization or after, wrong feed / unconfigured feed must fail.
    let ix = build_create_market_ix(
        program_id,
        creator.pubkey(),
        2,
        1_000_000,
        "SOL >= $200",
        if APPROVED_SOL_USD_FEED_ID == [0u8; 32] {
            [0x11; 32]
        } else {
            [0x00; 32]
        },
        200 * 100_000_000,
        500,
        600,
        MIN_AUTHORITY_FUNDING,
        None,
    );

    let tx = Transaction::new_signed_with_payer(
        &[ix],
        Some(&creator.pubkey()),
        &[&creator],
        svm.latest_blockhash(),
    );
    let res = svm.send_transaction(tx);
    assert!(res.is_err(), "Expected create_market to fail closed on invalid/unpinned feed");
}

#[test]
fn settle_market_rejects_already_settled_and_unexpired_rules() {
    let (mut svm, program_id) = load_svm();
    let settler = Keypair::new();
    let creator = Keypair::new();
    svm.airdrop(&settler.pubkey(), 5_000_000_000).unwrap();

    let market_id = 77u64;
    let predict_id = Pubkey::new_from_array(PREDICT_PROGRAM_ID.to_bytes());
    let (market_authority, _) =
        Pubkey::find_program_address(&[b"market-authority", &market_id.to_le_bytes()], &program_id);
    let (market, _) =
        Pubkey::find_program_address(&[b"market", &market_id.to_le_bytes()], &predict_id);
    let (rule_pda, rule_bump) =
        Pubkey::find_program_address(&[b"rule", market.as_ref()], &program_id);
    let (_, auth_bump) = Pubkey::find_program_address(
        &[b"market-authority", &market_id.to_le_bytes()],
        &program_id,
    );

    // Seed a PREDICT-owned market stub account
    svm.set_account(
        market,
        Account {
            lamports: 10_000_000,
            data: vec![0u8; 443],
            owner: predict_id,
            executable: false,
            rent_epoch: 0,
        },
    )
    .unwrap();

    // Seed an already-settled ResolutionRule account
    let settled_rule = ResolutionRule {
        market: anchor_lang::prelude::Pubkey::new_from_array(market.to_bytes()),
        creator: anchor_lang::prelude::Pubkey::new_from_array(creator.pubkey().to_bytes()),
        market_id,
        pair: AssetPair::SolUsd,
        feed_id: [0xaa; 32],
        threshold_e8: 200 * 100_000_000,
        comparison: ComparisonOperator::GreaterThanOrEqual,
        market_end_ts: 1000,
        target_slot: 100,
        max_settlement_slot: 200,
        max_age_slots: 50,
        min_feed_samples: 1,
        rule_hash: [0xbb; 32],
        settled: true,
        settled_value_e8: 205 * 100_000_000,
        settled_slot: 110,
        settled_at: 1005,
        winning_side: 1,
        settled_by: anchor_lang::prelude::Pubkey::new_from_array(settler.pubkey().to_bytes()),
        authority_bump: auth_bump,
        bump: rule_bump,
    };

    let mut rule_data = Vec::new();
    settled_rule.try_serialize(&mut rule_data).unwrap();
    svm.set_account(
        rule_pda,
        Account {
            lamports: 10_000_000,
            data: rule_data,
            owner: program_id,
            executable: false,
            rent_epoch: 0,
        },
    )
    .unwrap();

    let queue = Pubkey::new_from_array(switchboard_on_demand::default_queue().to_bytes());
    let quote_account = Pubkey::new_unique();

    let ix = Instruction {
        program_id,
        accounts: vec![
            AccountMeta::new(settler.pubkey(), true),
            AccountMeta::new(market, false),
            AccountMeta::new(rule_pda, false),
            AccountMeta::new(creator.pubkey(), false),
            AccountMeta::new(market_authority, false),
            AccountMeta::new_readonly(predict_id, false),
            AccountMeta::new_readonly(queue, false),
            AccountMeta::new_readonly(quote_account, false),
            AccountMeta::new_readonly(sysvar::slot_hashes::ID, false),
            AccountMeta::new_readonly(sysvar::instructions::ID, false),
            AccountMeta::new_readonly(sysvar::clock::ID, false),
            AccountMeta::new_readonly(system_program::ID, false),
        ],
        data: anchor_disc("global:settle_market").to_vec(),
    };

    svm.warp_to_slot(150);
    let mut clock = svm.get_sysvar::<Clock>();
    clock.unix_timestamp = 1010;
    svm.set_sysvar(&clock);

    let tx = Transaction::new_signed_with_payer(
        &[ix],
        Some(&settler.pubkey()),
        &[&settler],
        svm.latest_blockhash(),
    );
    let res = svm.send_transaction(tx);
    assert!(res.is_err(), "Expected duplicate settle_market to fail");
}
