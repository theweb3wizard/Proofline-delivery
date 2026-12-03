# GitHub Codespaces Setup Guide

Proofline is configured so all Rust, Cargo, Solana CLI, and Anchor 0.31.1 compilation runs remotely inside GitHub Codespaces—nothing needs to be installed on your Windows PC.

## 1. Open in GitHub Codespaces

1. Push this repository to a private or public GitHub repository.
2. On GitHub, click **Code → Codespaces → Create codespace on main**.
3. Wait for `.devcontainer/setup.sh` to finish installing:
   - Node.js 22.x & pnpm 9.x
   - Rust stable (`rustfmt`, `clippy`)
   - Solana CLI `v2.1.0` (configured for `devnet`)
   - Anchor CLI `0.31.1` via AVM
   - Workspace npm dependencies

> `setup.sh` is idempotent: if you re-run `bash .devcontainer/setup.sh`, it will not break your environment. Cargo registry and pnpm store volumes are cached across rebuilds.

## 2. Verify the Build and Tests

In the Codespaces terminal:

```bash
# 1. Domain logic & Anchor discriminator checks
pnpm verify:core

# 2. Frontend TypeScript check & production build
pnpm --filter @proofline/web exec tsc --noEmit
pnpm --filter @proofline/web build

# 3. Anchor program build & Rust unit/LiteSVM tests
cd onchain
anchor build
cargo test -p proofline
```

## 3. Deploy to Solana Devnet (Devnet-Only Keypair)

Never use a mainnet wallet or commit keypairs to Git.

```bash
# Fund your generated devnet CLI wallet
solana address
solana airdrop 2 --url devnet
# Or use PREDICT's faucet (also drips 0.2 SOL + 1000 mUSDC):
curl -X POST https://pm-amm-devnet.vercel.app/api/faucet \
  -H 'content-type: application/json' \
  -d "{\"wallet\":\"$(solana address)\"}"

# Generate a fresh devnet-only program keypair (excluded by .gitignore)
cd onchain
mkdir -p target/deploy
solana-keygen new --no-bip39-passphrase -o target/deploy/proofline-keypair.json
anchor keys sync

# Rebuild with synced program ID and deploy to devnet
anchor build
anchor deploy --provider.cluster devnet
```

After deploying:
1. Copy the deployed program ID into `apps/web/.env.local` as `NEXT_PUBLIC_PROOFLINE_PROGRAM_ID=<PROGRAM_ID>`.
2. Confirm `NEXT_PUBLIC_SWITCHBOARD_FEED_ID` in `apps/web/.env.local` matches `APPROVED_SOL_USD_FEED_ID` in `onchain/programs/proofline/src/lib.rs`.
3. Start the frontend:
   ```bash
   pnpm --filter @proofline/web dev
   ```
   Codespaces will automatically forward port `3000`.
