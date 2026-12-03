# Proofline technology stack

## Frontend

- Next.js 16 + React 19 + TypeScript.
- Custom CSS system for the luxury-technical visual direction; avoid a component-library detour.
- `@solana/web3.js` for PDA derivation, raw Proofline instruction construction and RPC.
- `@pm-amm/sdk` 0.1.x for PREDICT reads, liquidity deposits, swaps and claim-winnings. Do not use its normal `createMarket` path for Proofline markets, because that path makes the connected wallet the PREDICT market authority.
- `@switchboard-xyz/on-demand` 3.10.x for managed oracle update instructions and canonical quote account derivation.
- Add wallet-standard/Phantom/Solflare connection UI locally; use devnet only.

## On-chain

- Rust + Anchor 0.31.1 for the standalone Proofline controller.
- `switchboard-on-demand = { version = "0.13.0", features = ["anchor", "devnet"] }` for quote verification.
- Raw CPI into PREDICT's existing deployed devnet program; no PREDICT source fork required.
- PREDICT continues to own pm-AMM math, collateral accounting, final accrual, outcome mint/burn and redemption.

## Rule representation

- Feed ID: exact 32-byte Switchboard feed hash.
- Pair: SOL/USD only in v1.
- Comparator: `gte` or `lte`.
- Threshold: USD fixed point, integer scaled by 1e8.
- `market_end_ts`: PREDICT wall-clock expiry; settlement cannot occur before this time.
- `target_slot` / `max_settlement_slot`: signed quote slot range; not an exact UTC-time assertion.
- `max_age_slots`: freshness limit enforced by Switchboard's verifier.
- `min_feed_samples`: floor for the selected feed's configured sample policy; separate from signature verification.

## Why no AI dependency in v1

The resolution question must never be interpreted by a model at settlement time. A structured rule builder generates the question and validates its fields. AI may later help draft a question, but the creator must confirm the structured specification before market creation. On-chain logic remains deterministic.
