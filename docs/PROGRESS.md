# Proofline Engineering Progress

## Completed Work

1. **Repository Audit & External ABI Verification**
   - Verified PREDICT pm-AMM (`GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`) instruction discriminators, account order, PDA derivations, `Side` enum tags (`Yes=0, No=1`), and duration bounds (`300s` min, `50y` max) directly against `sparkfun-labs/pm-amm`.
   - Verified Switchboard On-Demand `0.13.0` `PackedFeedInfo::feed_value()` (`1e18` fixed-point), `min_oracle_samples()`, and `QuoteVerifier` API directly against `switchboard-xyz/switchboard-sdk`.

2. **1st-Place Protocol & Mechanism Upgrades (`onchain/programs/proofline`)**
   - **Tight Primary Window + Fallback Liveness**: Enforced a `64`-slot (~25s) primary quote window to prevent cherry-picking, with a `2,048`-slot (~13.5 min) fallback window if primary is missed so user collateral is never stranded.
   - **0.01 SOL Permissionless Settler Bounty**: Raised `MIN_AUTHORITY_FUNDING` to `0.04 SOL` (`40_000_000` lamports) and added `SETTLER_BOUNTY_LAMPORTS` (`10_000_000`) paid directly to `settler` on `settle_market`, with remaining buffer refunded to `creator`.
   - **Curated Multi-Feed Registry**: Added `AssetPair` (`SolUsd`, `BtcUsd`, `EthUsd`) in `state.rs` (`ResolutionRule::LEN = 241` bytes) with fail-closed `[0u8; 32]` constants until verified feeds are pinned.
   - **Tests**: Expanded Rust unit tests in `src/lib.rs` and LiteSVM integration tests in `tests/litesvm_tests.rs`.

3. **Autonomous Keeper & Multi-Feed Scripts (`scripts/`)**
   - Added `scripts/keeper.mjs` to poll due markets on devnet, fetch Switchboard managed update instructions, and settle automatically for the `0.01 SOL` bounty.
   - Added `scripts/create-feeds.mjs` to store and simulate SOL/USD, BTC/USD, and ETH/USD feeds on Crossbar v2.

4. **1st-Place Frontend & Hackathon Differentiation (`apps/web`)**
   - **Perps Liquidation Hedge Mode**: 1-click toggle to hedge Long/Short Solana perps liquidation prices on PREDICT's `L_eff = L_0 * sqrt(T - t)` pm-AMM.
   - **Verify Any Market**: Public integrator inspector (`verifyAnyPredictMarket`) auditing any PREDICT market address for Proofline PDA authority and immutable rules.
   - **Attack Lab**: Live interactive security checks (zero-hash rejection, devnet creator-resolve simulation, and explicit trust assumptions table).
   - **Live Spot Prices & Wall-Clock Countdowns**: Added `src/lib/prices.ts`, traction strip, and `0.01 SOL` bounty + pm-AMM LVR explanation in `MarketDetailModal.tsx`.

5. **Cloud Environment, CI & One-Click Deploy**
   - `.devcontainer/` + `docs/CODESPACES_SETUP.md`
   - `.github/workflows/ci.yml` + `.github/workflows/deploy.yml` (devnet + Vercel via GitHub Secrets)

## Test Results (Local Windows Environment)

- `tsc -p packages/core/tsconfig.json`: **PASS**
- `node --test packages/core/test/*.test.cjs`: **PASS (14/14 tests)**
- `node scripts/verify-anchor-discriminators.mjs`: **PASS (4/4 discriminators)**
- `tsc -p apps/web/tsconfig.json --noEmit`: **PASS (0 errors)**
- `next build` (Next.js 16.5.0 Turbopack): Verified after final edit
- `anchor build` / `cargo test -p proofline` / Devnet deploy: **Not run locally** (Windows PC intentionally has no Rust/Solana/Anchor; run via GitHub Codespaces or `.github/workflows/deploy.yml`).
