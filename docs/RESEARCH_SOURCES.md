# Primary technical references checked while preparing this package

The local agent should re-check these pages against the exact versions installed at handoff; Solana programs and SDKs can change.

## Hackathon and PREDICT

- Perps and Prediction Markets hackathon: https://hackathons.solana.com/hackathons/perps-and-prediction-markets
- PREDICT's builder kit: https://predict-pm-amm.dev/hackathon.md
- PREDICT docs: https://predict-pm-amm.dev/
- PREDICT source repository: https://github.com/sparkfun-labs/pm-amm
- PREDICT's devnet program account: https://explorer.solana.com/address/GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y?cluster=devnet
- PREDICT builder guide documents `resolve_market` as authority-only/manual and describes Switchboard/Pyth oracle settlement as an integration opportunity.

## Switchboard

- Switchboard On-Demand docs: https://docs.switchboard.xyz/on-demand
- Current On-Demand JavaScript SDK README: https://github.com/switchboard-xyz/switchboard-sdk/blob/main/solana/javascript/on-demand/README.md
- Current Switchboard On-Demand Rust SDK: https://github.com/switchboard-xyz/switchboard-sdk/tree/main/solana/rust/switchboard-on-demand
- Official Solana feed integration examples: https://github.com/switchboard-xyz/sb-on-demand-examples/tree/main/solana/feeds
- Official Switchboard sample default feed ID is explicitly labelled BTC/USD in the example utility; do not reuse it as a SOL/USD feed: https://github.com/switchboard-xyz/sb-on-demand-examples/blob/main/solana/feeds/basic/scripts/utils.ts
- Official prediction-market feed verification example: https://github.com/switchboard-xyz/sb-on-demand-examples/tree/main/solana/prediction-market
- Feed explorer: https://ondemand.switchboard.xyz/
- Crossbar default endpoint: https://crossbar.switchboard.xyz

## Relevant implementation details verified against source

- PREDICT `initialize_market` takes `(market_id: u64, end_ts: i64, name: String, initial_price_bps: u16)` and initializes market, YES/NO mints, collateral vault and metadata accounts.
- PREDICT `resolve_market` takes `Side` and verifies the signer equals `market.authority`; its `Side` Borsh variants are `Yes = 0`, `No = 1`.
- PREDICT's deployed devnet program ID and mock USDC mint are copied from its published builder kit/README; verify current values before sending transactions.
- Switchboard's current feed-hash path uses managed update instructions from `Queue.fetchManagedUpdateIxs(...)` and a canonical `OracleQuote` PDA. Legacy PullFeed is explicitly described as a compatibility path.
- Switchboard's current Rust examples verify a quote with `QuoteVerifier`, queue, slot-hash sysvar, instructions sysvar, current slot and a maximum age. `PackedFeedInfo::feed_value()` is fixed-point with `PRECISION = 18`; `min_oracle_samples()` describes the feed's configured sample policy.

The feed explorer is a JavaScript application and did not expose its live feed catalogue through static page retrieval during this build. The project therefore leaves the on-chain SOL/USD feed constant fail-closed until the exact Solana-devnet SOL/USD hash is inspected and pinned locally.

This file is a source index, not a substitute for reviewing the source, SDK versions and deployed IDL before devnet transactions.
