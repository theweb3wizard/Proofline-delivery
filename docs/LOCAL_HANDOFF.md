# Local handoff checklist for Claude Code / Codex

This package contains the product preview, deterministic domain logic and a standalone Anchor controller implementation. Complete the remaining toolchain, compile, integration and devnet checks in order. Do not skip security gates or remove preview labels early.

## 1. Toolchain and dependencies

```bash
node --version                 # Node 22+
pnpm --version                 # pnpm 9+
rustc --version                # stable toolchain
cargo --version
solana --version               # Solana CLI 2.x/3.x compatible with Anchor 0.31
anchor --version               # Anchor 0.31.1
```

Install workspace dependencies and verify the implemented deterministic domain package:

```bash
pnpm install
pnpm verify:core
pnpm verify:web-syntax
```

## 2. Generate the real Proofline program ID

The included `declare_id!` is a valid placeholder public key with no private key in this archive. Generate a new local program keypair and sync it:

```bash
cd onchain
mkdir -p target/deploy
solana-keygen new --no-bip39-passphrase -o target/deploy/proofline-keypair.json
anchor keys sync
```

Confirm `declare_id!` in `programs/proofline/src/lib.rs` matches `[programs.devnet]` in `Anchor.toml`. Never commit the generated keypair.

## 3. Pin the approved SOL/USD feed before compiling

- Open the official [Switchboard On-Demand Explorer](https://ondemand.switchboard.xyz/) and identify an actual Solana **devnet** SOL/USD feed. Do not copy sample hashes from unrelated BTC/SOL examples or from the Sui chain.
- Inspect the feed job definition, source diversity, aggregation and oracle sample/quorum settings.
- Replace the fail-closed `APPROVED_SOL_USD_FEED_ID = [0u8; 32]` in `programs/proofline/src/lib.rs` with the verified 32-byte hash.
- Set the identical `NEXT_PUBLIC_SWITCHBOARD_FEED_ID` in `apps/web/.env.local`.
- If a reliable SOL/USD devnet feed cannot be verified, create a custom Switchboard feed using appropriate independent SOL/USD price sources and pin its hash. Do not enable arbitrary user-selected feeds while the product labels them SOL/USD.

## 4. Validate external ABI before compiling

Read the current PREDICT `HACKATHON.md` and `https://predict-pm-amm.dev/hackathon.md`. Confirm the devnet program ID and initialize/resolve account order against the current deployed IDL:

- PREDICT devnet program: `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`
- PREDICT devnet collateral mint: `3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ`
- PREDICT initialize account order and `initialize_market` discriminator.
- PREDICT `resolve_market` discriminator and Borsh enum tags (`Side::Yes = 0`, `Side::No = 1`).
- Token Metadata program ID and metadata PDA derivation.
- PREDICT's minimum market duration and Market account PDA seeds.

The controller intentionally uses raw CPI data instead of depending on PREDICT's Anchor 1.0 Rust crate. Add tests that compare the raw CPI payload to the live/deployed IDL. If the current PREDICT ABI differs, fix it; do not assume.

## 5. Compile and test the controller

```bash
cd onchain
anchor build
cargo test -p proofline
```

Resolve dependency/API issues explicitly. Do not remove Switchboard quote verification or disable security checks to make compilation pass.

Add Anchor integration tests for:

- create market succeeds and its PREDICT authority equals the Proofline PDA;
- creator cannot call PREDICT `resolve_market` directly;
- Proofline PDA can create the PREDICT market and market PDA/mints/vault/metadata match expected derivations;
- rule account stores all immutable fields and hash;
- malformed market name, threshold, funding, window, age and feed policy fail;
- wrong canonical quote/feed fails;
- quote signed before target / after window / future fails;
- stale quote and insufficient feed sample policy fail;
- valid quote settles through CPI and records the receipt;
- second settle fails;
- winning tokens redeem through PREDICT `claim_winnings`;
- unused authority-PDA rent buffer is returned to the recorded creator only after successful settlement.

Run PREDICT's current tests for reference if possible. Preserve PREDICT's math, liquidity, accounting and payout behaviour.

## 6. Deploy to devnet only

- Deploy Proofline controller to devnet; record its new program ID.
- Use the existing PREDICT devnet deployment; do not deploy or fork PREDICT unless the local CPI tests show its deployed ABI cannot be used.
- Build/export the Proofline IDL and pin its hash/revision.
- Find a real SOL/USD Switchboard devnet feed in the official explorer.
- Inspect its feed jobs, oracle sample policy, queue and source diversity. Confirm the configured default queue and canonical quote account behaviour on devnet.
- Use the PREDICT builder kit faucet for mock USDC and devnet SOL. Confirm the rent buffer covers the market + mints + vault + metadata; default 0.1 SOL is only an initial estimate.

## 7. Frontend transaction integration

- Add wallet-standard/Phantom/Solflare adapter and enforce devnet.
- Use the Proofline controller instruction builder for market creation. Never call `PmAmmClient.send.createMarket` for a Proofline market.
- After Proofline `create_market` CPI succeeds, use `PmAmmClient` against the original PREDICT ID and collateral mint for liquidity/trading/claiming.
- Build Switchboard managed-update instructions from the connected wallet's public key, derive canonical quote account and append Proofline `settle_market` in the same transaction.
- Read on-chain rule state and confirmed settlement event/account data for proof receipts. Never display a browser-calculated result as final.
- Keep `Local preview` / `not on-chain` labels until the complete devnet lifecycle is tested.

## 8. Required end-to-end acceptance

A fresh browser session must be able to:

1. connect a wallet on devnet;
2. create a SOL/USD market and immutable rule;
3. observe the market's PREDICT authority is the Proofline PDA, not the creator;
4. fund liquidity and trade YES/NO;
5. wait until market expiry and target slot;
6. submit a valid Switchboard quote and settle with a different wallet;
7. inspect the on-chain proof receipt;
8. redeem winning outcome tokens through PREDICT.

Also run negative tests proving the creator cannot resolve manually and stale/wrong-feed/out-of-window quotes are rejected.

## 9. Submission quality

- Deploy a stable URL and pin all relevant program IDs.
- Have 3–5 objectively verifiable SOL/USD threshold markets only if they can be fully settled.
- Record a concise demo that shows the authority PDA, trade, permissionless settle, receipt and redemption.
- Include transaction signatures, deployed program IDs, test results and source commit in the Devpost submission.
