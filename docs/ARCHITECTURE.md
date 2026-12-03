# Architecture and product flow

## Product statement

Proofline makes objective resolution conditions part of a prediction market before trading. It launches PREDICT markets with a Proofline-controlled authority PDA, stores the resolution rule in a write-once PDA, uses PREDICT's existing pm-AMM for trading and payout, and verifies Switchboard oracle evidence before permissionless settlement.

## Why a controller program instead of a PREDICT fork

PREDICT's existing resolver is authority-only. Rather than modifying its source or account layout, Proofline creates each market with a per-market PDA as PREDICT's `authority` and rent payer. The creator funds account-creation rent but is not the authority. Only the Proofline program can sign for this PDA. Proofline verifies the rule and oracle quote, then CPI-calls PREDICT's existing `resolve_market` instruction. This preserves PREDICT's math, accounting, final accrual, token burn and redemption logic.

## Lifecycle

1. **Create rule + market.** The creator submits an objective SOL/USD rule and a unique market ID. The controller contains a fail-closed `APPROVED_SOL_USD_FEED_ID` constant; it rejects market creation until the operator pins the exact SOL/USD Switchboard feed hash verified from the official explorer. This prevents a user from labelling an arbitrary feed as SOL/USD. Proofline creates a `ResolutionRule` PDA and CPI-calls PREDICT `initialize_market` using `[b"market-authority", market_id]` as its authority signer. Creator funds a bounded 0.02–0.25 SOL rent buffer; the UI defaults to 0.1 SOL.
2. **Commit.** Rule data is stored in the rule PDA. There is no instruction to modify the rule. The market authority is a Proofline PDA, not the creator wallet.
3. **Fund and trade.** Users add liquidity and trade using PREDICT's existing `deposit_liquidity` and `swap` instructions / SDK. The creator cannot call PREDICT's authority-only `resolve_market` because they do not control the market authority PDA.
4. **Prepare oracle quote.** A settler obtains Switchboard managed-update instructions for the configured feed and derives the canonical `SwitchboardQuote` account.
5. **Settle.** The settler appends Proofline `settle_market` in the transaction. Proofline verifies the canonical account and Switchboard signature/slot/freshness through `QuoteVerifier`, checks the exact configured feed and committed slot window, evaluates the integer threshold, then CPI-calls PREDICT `resolve_market` with the authority PDA signature.
6. **Record proof.** The rule PDA records outcome, fixed-point observation, signed slot, timestamp and settler. An event provides a compact receipt. The unused authority-PDA rent buffer is returned to the creator after successful settlement.
7. **Redeem.** Traders claim winning tokens using PREDICT's existing `claim_winnings` flow.

## On-chain invariants

- Market authority is the Proofline PDA, not the market creator.
- The controller has no method to change a committed rule.
- The `ResolutionRule` PDA is associated with exactly one PREDICT market.
- Settlement checks the market is past PREDICT's `end_ts`.
- The oracle quote account is canonical for Switchboard's configured default queue.
- The Switchboard quote is cryptographically verified; its feed ID must exactly match the committed feed.
- Quote signed slot must be within `[target_slot, max_settlement_slot]` and not in the future.
- Quote age is limited by `max_age_slots`; the feed's configured minimum-sample policy must meet the committed floor. The v1 interface should use the one pinned SOL/USD feed only.
- Comparison is integer-only: threshold USD is scaled by 1e8; Switchboard values use 1e18.
- The PREDICT settlement CPI and Proofline receipt update occur in one atomic transaction.
- `settled == true` blocks replay; the first successful transaction is final.

## Important semantic choice

The product does not claim to know an exact historical exchange price at an exact UTC millisecond. The result uses the verified Switchboard quote supplied by the first successful on-chain settlement transaction; its signed slot must be in the committed window. PREDICT's market must also have reached its configured expiry timestamp. The UI and demo must explain both conditions. The slot-to-time display is an estimate, not a consensus timestamp. This design does not prove that the submitted quote was the earliest quote ever signed by Switchboard in that slot window; it proves that the submitted quote is authentic, fresh, in-window and the first one successfully used to settle the market. Do not market this as a historical tick recorder.
