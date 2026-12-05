# Proofline

**Prediction markets where nobody can rig the finish line — not even the person who created the market.**

> **Live App:** [proofline-eight-tau.vercel.app](https://proofline-eight-tau.vercel.app)  
> **Solana Devnet Program (`sBPFv3`):** `DUeuF5dSJtkhug3a3BCFvmU5mYbaWUrJJham73ka6dxC`  
> **PREDICT pm-AMM Engine (unmodified CPI target):** `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`

---

## The Problem (In Plain English)

Suppose you're a trader hedging a leveraged SOL position, or you're taking the other side of a price bet. You find a market, put your USDC in, and wait for expiry.

On most permissionless prediction market launchers, **the creator's wallet is the resolver**. That creates two silent dealbreakers for real users:

1. **Creator rug risk:** If the creator is losing on their own market, they can manually call `resolve` for the wrong side.
2. **Creator disappearance:** If the creator closes their laptop at expiry, nobody can settle the market and your capital sits frozen.

You shouldn't have to trust a stranger's wallet or a Discord mod to get paid when you're right.

---

## How Proofline Solves It

**Proof before position.** Proofline wraps [PREDICT's pm-AMM](https://pm-amm-devnet.vercel.app/) with a non-custodial Anchor controller that removes human discretion at the root:

1. **No human holds the "Resolve" key:** When a market is created, Proofline locks PREDICT's `authority` inside a per-market Program Derived Address (`[b"market-authority", market_id]`). Not even the market creator — and not even Proofline's deployer — can manually pick a winner.
2. **Rules are frozen before a single dollar trades:** The asset pair (`SOL/USD`, `BTC/USD`, `ETH/USD`), Pyth feed ID, integer threshold, comparison operator (`>=` or `<=`), and settlement window are committed to an immutable `241`-byte `ResolutionRule` PDA with **no update instruction**.
3. **Anyone can settle — and get paid `0.01 SOL` for doing it:** Once the market expires, any wallet or autonomous keeper can submit the live Pyth `PriceUpdateV2` account to settle the market and claim a `0.01 SOL` settler bounty from the creator's pre-funded rent buffer.
4. **Built for real trader workflows:** Includes a **Perp Liquidation Hedge** calculator (size a bounded downside hedge in 15 seconds), **1-Tap Burner Wallets + mUSDC Faucet** for zero-friction testing, and **Solana Actions / Blinks** (`/api/actions/market/[id]`) so markets can be traded or settled from a shareable link.

---

## Live Devnet Proof (Verified On-Chain)

Every claim below is backed by live transactions on Solana Devnet:

| Verification | Proof / Signature |
|---|---|
| **Anchor Program Deploy (`sBPFv3` / SIMD-0500)** | [`5BURLpKLxjXfVjzRLqGTVUrHuJW8NaTFFykfaVgoeaKoXmUZqHR2qxNWjqhpVYmmB9vMg9WBezJPsBNi1feh6fHi`](https://explorer.solana.com/tx/5BURLpKLxjXfVjzRLqGTVUrHuJW8NaTFFykfaVgoeaKoXmUZqHR2qxNWjqhpVYmmB9vMg9WBezJPsBNi1feh6fHi?cluster=devnet) |
| **E2E Market Creation (`#1796453079009`, `SOL/USD >= $50`)** | [`5YVESUDGg9v5WYvHtGKsSNrxNkkLW36NvqTbdoB7fKaNFvQcAaerCrxBMiMoqjaa8gXqSqdqmfwkNmEHs1i6ftm2`](https://explorer.solana.com/tx/5YVESUDGg9v5WYvHtGKsSNrxNkkLW36NvqTbdoB7fKaNFvQcAaerCrxBMiMoqjaa8gXqSqdqmfwkNmEHs1i6ftm2?cluster=devnet) |
| **Permissionless Pyth Settlement (slot `529659143`, `$57.5218`, `YES`)** | [`3S5KHnt1SUZUSGVRqXESnoF3aQxTEMcC8M7JUbKkDXEdkGrZZfx5WCpMJFQPQwo7xUXMSqnKiuCSYgfzZ8hftdDZ`](https://explorer.solana.com/tx/3S5KHnt1SUZUSGVRqXESnoF3aQxTEMcC8M7JUbKkDXEdkGrZZfx5WCpMJFQPQwo7xUXMSqnKiuCSYgfzZ8hftdDZ?cluster=devnet) |
| **Creator Direct-Resolve Attack (`#1796416839007`)** | Rejected on-chain by PREDICT with `Custom: 6008` (`Unauthorized`) |
| **Live Solana Action / Blink Endpoint** | [`/api/actions/market/1796453079009`](https://proofline-eight-tau.vercel.app/api/actions/market/1796453079009) (`HTTP 200`) |

---

## Try It in 60 Seconds

1. Open **[proofline-eight-tau.vercel.app](https://proofline-eight-tau.vercel.app)**.
2. Click **1-Tap Burner A** (or connect Phantom / Solflare switched to **Devnet**) and click **Faucet** to receive test mUSDC.
3. Launch a **SOL/USD**, **BTC/USD**, or **ETH/USD** market (or use the **Perp Protection** hedge builder).
4. Trade **YES** or **NO** directly on PREDICT's pm-AMM.
5. Inspect the market's `ResolutionRule` PDA and Authority PDA (`FhoPrd…` — owned by Proofline, not the creator), then settle permissionlessly via **Pyth** once the window opens.

---

## Deep Technical Architecture

### 1. Controller-Over-CPI (Zero Forking of PREDICT)

Rather than forking PREDICT's pm-AMM, account layouts, or payout math, Proofline acts as a **standalone Anchor controller** (`DUeuF5dSJtkhug3a3BCFvmU5mYbaWUrJJham73ka6dxC`):

- **`create_market`**: Validates the asset pair against pinned Pyth feed IDs (fail-closed if unconfigured), transfers a bounded SOL buffer (`0.04–0.25 SOL`) from creator to the per-market `market_authority` PDA, CPI-calls PREDICT's `initialize_market` with `market_authority` as signer/authority, and initializes the immutable `241`-byte `ResolutionRule` PDA (`[b"rule", market]`).
- **Trading**: Users trade YES/NO tokens directly against PREDICT's unmodified pm-AMM pools.
- **`settle_market`**: Permissionless. Verifies the Pyth `PriceUpdateV2` account (`pyth-solana-receiver-sdk = "=1.0.1"`), converts the oracle price using pure integer `1e8` fixed-point arithmetic (zero floating-point rounding), enforces the time/slot window, CPI-calls PREDICT `resolve_market` signed by `market_authority`, pays the `0.01 SOL` bounty to the settler, and refunds any remaining rent buffer to the creator.

### 2. Anti-Cherry-Picking & Liveness Windows

A common oracle-settlement attack is sitting out an initial window to cherry-pick a favorable quote minutes later. Proofline defends both sides:
- **Primary window (`64` slots, ~25s):** Tight observation window immediately after `target_slot` where quotes must land promptly.
- **Fallback window (`2048` slots, ~13.6m):** If network congestion delays the primary window, fallback opens so user collateral is never stranded.
- **First valid settlement locks the outcome** (`AlreadySettled` enforced on any repeat call).

### 3. Pinned Pyth Devnet Push Feeds (`rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ`)

Proofline pins the exact 32-byte Pyth feed IDs in program constants (`approved_feed_for_pair`) so a creator cannot spoof an illiquid or unrelated feed:

| Pair | Pyth Feed ID | Devnet `PriceUpdateV2` Account |
|---|---|---|
| `SOL/USD` | `0xef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d` | `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE` |
| `BTC/USD` | `0xe62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43` | `4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo` |
| `ETH/USD` | `0xff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace` | `4Ruku1Seg5iaUQT9pQmbfR9RB1r4iYWmiZhrh9A2idwo` |

---

## Repository Layout

```text
apps/web/                   Next.js 16 + React 19 frontend, Blinks API, pm-AMM & Pyth adapters
packages/core/              Deterministic TypeScript rule compiler, fixed-point evaluator & tests
onchain/programs/proofline/ Anchor 0.31.3 controller (sBPFv3) + Rust unit & LiteSVM tests
scripts/keeper.mjs          Autonomous permissionless settlement keeper (earns 0.01 SOL/market)
scripts/                    Discriminator verification & core CI check scripts
.github/workflows/          CI (Rust/LiteSVM/Clippy + sBPFv3 build + Core/Next.js) & deploy workflows
```

---

## Local Verification & Keeper

```bash
# 1. Verify @proofline/core (14 tests), Anchor discriminators (4), TypeScript & Next.js build
pnpm install
./scripts/verify-core.sh
pnpm --filter @proofline/web build

# 2. Run the autonomous settlement keeper on Devnet
PROOFLINE_PROGRAM_ID=DUeuF5dSJtkhug3a3BCFvmU5mYbaWUrJJham73ka6dxC \
SOLANA_RPC_URL="https://api.devnet.solana.com" \
KEEPER_KEYPAIR_PATH=~/.config/solana/id.json \
node scripts/keeper.mjs
```

---

## CI & Verification Status

| Check | Status |
|---|---|
| `@proofline/core` deterministic rule & fixed-point tests | **14 / 14 passing** |
| Anchor instruction discriminator checks | **4 / 4 passing** |
| Rust unit tests, LiteSVM integration suite & `clippy -D warnings` | **Passing** (`Proofline CI`) |
| Next.js 16 production build & TypeScript check | **Passing** (deployed on Vercel) |
| Solana Devnet `sBPFv3` deployment & live E2E `create -> settle` | **Verified & Finalized** |
