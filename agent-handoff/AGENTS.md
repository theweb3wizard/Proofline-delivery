# Instructions for the local Claude Code / Codex agent

You are continuing Proofline, a Solana hackathon project targeting first place in the main Perps and Prediction Markets competition. Do not replace the product thesis with a generic prediction-market UI, an AI chatbot or a different project.

## Product thesis

Proofline makes prediction-market settlement conditions committed before trading. The creator does not hold the authority that selects the winning side. The platform uses a Proofline-controlled PDA as PREDICT's market authority, PREDICT pm-AMM for trading and payout, and Switchboard's verified oracle quote for deterministic settlement.

## First priority: compile and verify the controller

Read `docs/ARCHITECTURE.md`, `docs/SECURITY_MODEL.md`, `docs/LOCAL_HANDOFF.md` and `onchain/programs/proofline/src/lib.rs`.

Do not fork PREDICT by default. Proofline is designed as a standalone Anchor controller and calls the existing PREDICT devnet program by CPI. The market authority is `[b"market-authority", market_id.to_le_bytes()]` under the Proofline program. Creator funds this PDA's rent costs; the creator wallet is not the PREDICT market authority.

Critical checks:
- Before any market can be created, pin the fail-closed `APPROVED_SOL_USD_FEED_ID` constant to a real Solana-devnet SOL/USD Switchboard feed verified from the official explorer. Set the same value in `NEXT_PUBLIC_SWITCHBOARD_FEED_ID`. Never accept arbitrary caller feed hashes while labelling markets SOL/USD.
- Verify raw PREDICT CPI discriminators, Borsh args, account order and PDA derivations against current official source/IDL.
- Verify the `market_authority` PDA can pay for PREDICT's market/mint/vault/metadata creation after receiving the rent top-up.
- Verify `resolve_market` Side enum Borsh tags and resolver accounts.
- Compile Anchor 0.31.1 + Switchboard On-Demand 0.13.0. Resolve compatibility issues without disabling verification.
- Verify Switchboard quote canonical account, `QuoteVerifier`, signed slot, feed ID, `feed_value()` scale 1e18 and `min_oracle_samples()` semantics.
- If Switchboard's current API differs from the included code, adapt to current official examples and add tests. Never parse unsigned HTTP price data.
- Verify rule PDA is write-once: there is no instruction to edit fields or select an outcome.
- Prove the creator cannot call PREDICT's resolver because the market authority is the Proofline PDA.
- Confirm a successful settle transaction invokes PREDICT's official final accrual/resolution and is atomic with the Proofline receipt update.

## Second priority: complete the real user experience

Implement wallet connection on Solana devnet. Use Proofline `create_market` (not PREDICT's normal SDK create-market method). Use `@pm-amm/sdk` with the original PREDICT program ID for liquidity, swaps and claims. Build Switchboard managed update instructions and append Proofline `settle_market` to the same transaction. Read confirmed rule accounts/events for all status and receipts.

Preserve the existing product design. Improve the rule builder so users understand market end time, target slot, quote window and the actual semantics: the first successful settlement transaction supplies one authentic, fresh, in-window quote; this does not prove it was the earliest quote ever signed off-chain. No mock price or local draft should look like a real trade or settlement.

## Acceptance criteria (must all pass)

1. `pnpm verify:core` passes.
2. `anchor build` passes.
3. `cargo test -p proofline` passes.
4. Anchor integration tests cover valid and invalid creation/settlement.
5. `next build` succeeds.
6. Devnet creation creates a PREDICT market whose authority is the Proofline PDA.
7. The creator's wallet cannot resolve manually.
8. A second wallet can settle using a valid quote from the configured feed.
9. Wrong feed, stale quote, wrong window, insufficient feed policy and duplicate settlement all fail.
10. PREDICT `claim_winnings` pays the winning token holder.
11. UI proof receipt values come from confirmed chain state/event data.
12. A clean demo from a fresh wallet reaches create → trade → permissionless settle → receipt → claim.

Do not declare the project complete or remove preview labels before these are proven. Keep deployment keypairs out of source control. Update `docs/LOCAL_HANDOFF.md` with all actual commands/results, including anything that remains blocked.
