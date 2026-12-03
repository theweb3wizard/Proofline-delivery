# Security model and known limitations

## Trust assumptions

- Switchboard's oracle signer set, queue authorization and quote-verification program.
- The selected Switchboard feed's source jobs and aggregation configuration.
- PREDICT's deployed pm-AMM program and its upgrade authority.
- Proofline's own program and its upgrade authority. The creator cannot settle an individual market, but a program upgrade authority can change controller code until the program is made immutable or governed by an appropriate multisig.

## Protections implemented in the controller source

- A per-market Proofline PDA is the PREDICT market authority; the creator wallet is not.
- Proofline stores the rule in a PDA and exposes no instruction to update the rule.
- The market ID and PREDICT-derived market/mint/vault/metadata PDAs are validated before CPI.
- The exact PREDICT and Token Metadata program IDs are pinned in code.
- Only the default Switchboard queue and its canonical quote account are accepted.
- The controller fails closed until `APPROVED_SOL_USD_FEED_ID` is pinned to a real SOL/USD feed hash verified from Switchboard Explorer; a caller cannot choose an arbitrary feed and label it SOL/USD.
- Switchboard's official `QuoteVerifier` validates signatures, queue authorization, slot hash and freshness.
- Feed ID, signed slot window, quote freshness, positive price and feed sample policy are checked.
- PREDICT's own `resolve_market` is invoked using the market-authority PDA; no client-provided price or outcome is accepted.
- Successful resolution and rule receipt update are atomic; replay is rejected.

## Known limitations / required verification

- The source in this package has not been compiled with Rust/Anchor in this environment. Treat it as an implementation candidate until the local handoff compiles and tests it.
- PREDICT's `initialize_market` CPI account ABI and discriminator must be tested against the exact devnet deployment and current IDL before deployment.
- Anchor 0.31.1 + Switchboard On-Demand 0.13.0 are based on the current Switchboard example, but the actual local build must confirm transitive dependency resolution.
- The Switchboard `min_oracle_samples` value is feed configuration metadata, not the same thing as an independently counted number of signatures in this controller. `QuoteVerifier` performs signature/queue verification; the rule additionally enforces the feed's configured sample floor. Confirm the selected SOL/USD feed's configuration.
- The signed quote supplied in the first successful settlement transaction is the settlement observation. It is not a historical archive or exact UTC price snapshot, and the program does not prove that no earlier eligible Switchboard quote existed off-chain. The creator cannot alter the outcome, but a settler selects the eligible quote they submit within the precommitted window.
- A quote must be submitted while its signed slot remains in the configured window and fresh. A keeper/public submitter improves liveness; no off-chain service can override on-chain validity.
- One feed is used in v1. Before deploying, inspect the feed's underlying sources, aggregation, queue and sample/quorum settings. Do not enter a made-up feed hash. Pin the same verified 32-byte ID in the Rust constant and `NEXT_PUBLIC_SWITCHBOARD_FEED_ID`.
- The creator supplies a 0.02–0.25 SOL rent buffer to a per-market authority PDA. Remaining funds are returned only after successful settlement. A failed or abandoned market may leave the buffer locked; add an expiry/refund path only after designing it so it cannot reopen authority to the creator.
- The program upgrade authority remains a trust assumption. Use a dedicated devnet key for the hackathon; never expose a deploy keypair in the repository.
