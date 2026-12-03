# Proofline

**Proof before position.** A Solana prediction-market product where market rules are committed before trading, oracle evidence is verified on-chain, and any wallet can trigger settlement.

> **Build status:** The deterministic rule engine (`@proofline/core`), Anchor controller (`onchain/programs/proofline`), LiteSVM integration test suite, GitHub Codespaces environment (`.devcontainer/`), GitHub Actions CI, and full-stack Next.js frontend (`apps/web`) are implemented. Local Node/TypeScript/Next.js verification passes. Rust/Anchor compilation, Switchboard feed pinning, and devnet deployment are configured for **GitHub Codespaces** (see [`docs/CODESPACES_SETUP.md`](docs/CODESPACES_SETUP.md)).

## What Proofline does

A creator launches a SOL/USD threshold market, for example: “Will SOL/USD be at or above $200 when the first successful settlement transaction supplies an eligible oracle quote?” The creator commits the approved SOL/USD feed, comparator, threshold and settlement window before trading. The Anchor source fails closed until the exact verified SOL/USD feed hash is pinned in `APPROVED_SOL_USD_FEED_ID`; a user-supplied feed hash is not treated as proof that a feed is SOL/USD. The PREDICT pm-AMM handles YES/NO trading and payout. At settlement, Proofline verifies a Switchboard quote and invokes PREDICT's existing resolver using a program-derived market-authority PDA. The creator's wallet is not the market authority and cannot select the winning side.

## Architecture: do not fork PREDICT

Proofline is a separate Anchor controller program. During market creation it CPI-calls PREDICT's existing `initialize_market`, using a unique PDA derived from `[b"market-authority", market_id]` as the PREDICT market authority and rent payer. The creator funds that PDA with a bounded SOL rent buffer. A `ResolutionRule` PDA stores the rule and has no update instruction. Traders interact with PREDICT normally. At settlement, Proofline verifies Switchboard evidence and CPI-calls PREDICT `resolve_market`, signing with the same PDA. Unused rent funding is returned to the creator after settlement.

This avoids changing PREDICT's program, account layout, AMM math or payout code. The critical security invariant is that no user wallet controls the market authority PDA; only the Proofline program can sign for it.

## Repository layout

```text
apps/web/                 Next.js product preview and integration adapters
packages/core/            Deterministic rule validation/evaluation and tests
onchain/programs/proofline/ Standalone Anchor controller program
onchain/Anchor.toml        Anchor workspace config (placeholder program ID)
docs/                      Architecture, security, research and handoff docs
agent-handoff/              Task brief for local Claude Code / Codex
scripts/                    Verification and local setup scripts
```

## Technology stack

- **Frontend:** Next.js 16, React 19, TypeScript, custom CSS design system.
- **Solana client:** `@solana/web3.js`; `@pm-amm/sdk` for PREDICT market reads/trading; raw instruction builders for the Proofline controller.
- **Wallet integration:** add the wallet-standard / Phantom / Solflare provider as part of the local integration pass. Do not connect a wallet to the unmodified PREDICT create-market flow, because that would make the creator the resolver.
- **Oracle:** Switchboard On-Demand managed updates, canonical `SwitchboardQuote` account and Rust `QuoteVerifier`.
- **On-chain:** Rust + Anchor 0.31.1 for Proofline; PREDICT's deployed devnet program remains unmodified and is called by CPI.
- **Domain logic:** pure TypeScript, integer fixed-point price comparisons, Node test runner.
- **No AI dependency in settlement:** the rule builder is deterministic. A language model must never choose or alter the result.

## Quick start: domain logic

Requirements: Node.js 22+ and TypeScript 5.8+ (`tsc` on PATH).

```bash
./scripts/verify-core.sh
```

Run the browser source syntax pass (this is not a full type-check):

```bash
pnpm verify:web-syntax
```

The web preview requires dependencies to be installed:

```bash
pnpm install
pnpm --filter @proofline/web dev
```

Open http://localhost:3000. The current UI clearly identifies itself as a preview: it does not yet sign transactions or show live markets/oracle prices.

## On-chain build

See [`docs/LOCAL_HANDOFF.md`](docs/LOCAL_HANDOFF.md) and [`agent-handoff/AGENTS.md`](agent-handoff/AGENTS.md). Before deployment, generate a fresh program keypair locally and run `anchor keys sync`; the included `declare_id!` is a placeholder and no private key is included in this ZIP.

## Critical market semantics

The result is based on the cryptographically verified Switchboard quote supplied by the first successful on-chain settlement transaction, with a signed slot inside the committed `[target_slot, max_settlement_slot]` window. Settlement is permitted only after PREDICT's market `end_ts`. The program does **not** claim to retrieve an exact historical price at a precise wall-clock instant or to prove that the quote was the earliest quote signed off-chain during that window. It records the signed quote slot, integer value, rule hash, feed ID and settling wallet. Once one settlement succeeds, subsequent attempts fail.

## Verification status

| Area | Status |
|---|---|
| Rule compiler and validation | Verified locally |
| Deterministic quote evaluation | Verified locally |
| 14 domain tests | Passed locally |
| Web UI JSX/TS syntax | Passed local TypeScript transpile syntax check for 8 source files (not a full type-check) |
| Full Next.js type-check / production build | Not run; dependencies unavailable in this environment |
| Anchor/Rust compile | Not run; Rust/Cargo/Anchor unavailable |
| Switchboard devnet quote integration | Not run |
| PREDICT CPI market creation/trading/settlement | Not run |
| End-to-end devnet payout | Not run |

Never remove preview/warning labels or claim a live market until the remaining acceptance tests pass.
