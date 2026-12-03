# Proofline Engineering Progress

## Completed Work

1. **Repository Audit & External ABI Verification**
   - Verified PREDICT pm-AMM (`GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`) instruction discriminators, account order, PDA derivations, `Side` enum tags (`Yes=0, No=1`), and duration bounds (`300s` min, `50y` max) directly against `sparkfun-labs/pm-amm`.
   - Verified Switchboard On-Demand `0.13.0` `PackedFeedInfo::feed_value()` (`1e18` fixed-point), `min_oracle_samples()` (feed policy metadata, separate from `QuoteVerifier` signature checks), and `QuoteVerifier` API directly against `switchboard-xyz/switchboard-sdk`.
   - Verified `switchboard-on-demand 0.13.0` + Anchor `0.31.1` Cargo dependency pins (`blake3 = "=1.8.2"`, `constant_time_eq = "=0.3.1"`).

2. **Cloud Development Environment (GitHub Codespaces) & CI**
   - Created `.devcontainer/devcontainer.json` (Node 22, Rust stable, persistent Cargo/pnpm volumes, port 3000 forwarding).
   - Created idempotent `.devcontainer/setup.sh` (Solana CLI `v2.1.0`, AVM + Anchor `0.31.1`, devnet wallet generation, `pnpm install`).
   - Created `docs/CODESPACES_SETUP.md` and `.github/workflows/ci.yml` (Node/TS/Next.js + Rust/Anchor/Clippy/LiteSVM CI).

3. **On-Chain Controller Hardening & Tests (`onchain/programs/proofline`)**
   - Added `blake3 = "=1.8.2"`, `constant_time_eq = "=0.3.1"`, and `litesvm = "=0.6.1"` in `Cargo.toml`.
   - Raised `MIN_AUTHORITY_FUNDING` from `0.02 SOL` to `0.03 SOL` (`30_000_000` lamports) after calculating exact rent for PREDICT's Market + 2 Mints + Vault + 2 Metaplex Metadata accounts (~0.02015 SOL).
   - Added `MAX_MARKET_DURATION_SECS` check matching PREDICT's upper bound and bound `rule` bump in `SettleMarket`.
   - Expanded Rust unit tests in `src/lib.rs` and added LiteSVM integration tests in `tests/litesvm_tests.rs`.
   - Kept `APPROVED_SOL_USD_FEED_ID = [0u8; 32]` fail-closed until verified on Crossbar/Switchboard Explorer from Codespaces; added `scripts/create-sol-usd-feed.mjs`.

4. **Full-Stack Frontend (`apps/web`)**
   - Added `src/lib/wallet.ts` (Phantom, Solflare, and 1-Tap Devnet Burner A/B + PREDICT faucet integration).
   - Added `src/lib/rule-account.ts` (240-byte Borsh decoder for on-chain `ResolutionRule` accounts).
   - Added `src/lib/pm-amm-helpers.ts` (official PREDICT `marketState`, `quoteSwap`, `minOutput`, `fetchMarkets`) and `src/lib/markets.ts` (live market reads, balances, and `simulateCreatorResolveFailure`).
   - Built full interactive UI in `src/app/page.tsx` and `src/components/MarketDetailModal.tsx` (Create Market via Proofline controller, Trade & Liquidity via `@pm-amm/sdk`, Authority & Rule Proof, Creator-Resolve Negative Test, Permissionless Settle, On-Chain Proof Receipt, and Claim Winnings).

## Test Results (Local Windows Environment)

- `tsc -p packages/core/tsconfig.json`: **PASS**
- `node --test packages/core/test/*.test.cjs`: **PASS (14/14 tests)**
- `node scripts/verify-anchor-discriminators.mjs`: **PASS (4/4 discriminators)**
- `tsc -p apps/web/tsconfig.json --noEmit`: **PASS (0 errors)**
- `next build` (Next.js 16.5.0 Turbopack): **PASS (compiled, type-checked, 3/3 static pages generated)**
- `anchor build` / `cargo test -p proofline` / Devnet deploy: **Not run locally** (Windows PC intentionally has no Rust/Solana/Anchor; ready to run in GitHub Codespaces).

## Blockers / Remote-Only Steps

- `crossbar.switchboard.xyz` DNS resolution failed from this local network (`ENOTFOUND`), and Rust/Solana/Anchor are not installed locally by requirement.
- Next concrete action: Push repository to GitHub, open a **GitHub Codespace**, run `node scripts/create-sol-usd-feed.mjs` to pin `APPROVED_SOL_USD_FEED_ID`, run `anchor build && cargo test -p proofline`, deploy to devnet, set `apps/web/.env.local`, and execute the full devnet lifecycle test.
