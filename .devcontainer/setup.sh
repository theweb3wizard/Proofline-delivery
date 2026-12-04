#!/usr/bin/env bash
set -euo pipefail

SOLANA_VERSION="${SOLANA_VERSION:-2.2.14}"
ANCHOR_VERSION="${ANCHOR_VERSION:-0.31.1}"

echo "==> [1/6] Installing Linux build dependencies..."
sudo apt-get update -qq
sudo apt-get install -y --no-install-recommends \
  build-essential \
  pkg-config \
  libssl-dev \
  libudev-dev \
  libclang-dev \
  clang \
  llvm \
  protobuf-compiler \
  curl \
  git \
  jq \
  ca-certificates

echo "==> [2/6] Verifying Node.js 22.x and pnpm 9.x..."
node -v
if ! command -v pnpm >/dev/null 2>&1; then
  corepack enable
  corepack prepare pnpm@9.15.0 --activate
fi
pnpm -v

echo "==> [3/6] Verifying Rust stable toolchain..."
export PATH="$HOME/.cargo/bin:$PATH"
rustup default stable
rustup component add rustfmt clippy
rustc --version
cargo --version

echo "==> [4/6] Installing Solana CLI v${SOLANA_VERSION} (idempotent)..."
SOLANA_BIN_DIR="$HOME/.local/share/solana/install/active_release/bin"
export PATH="$SOLANA_BIN_DIR:$PATH"
if ! command -v solana >/dev/null 2>&1 || ! solana --version | grep -q "${SOLANA_VERSION}"; then
  sh -c "$(curl -sSfL "https://release.anza.xyz/v${SOLANA_VERSION}/install")"
fi
solana --version
solana config set --url devnet >/dev/null

if [ ! -f "$HOME/.config/solana/id.json" ]; then
  echo "==> Generating a devnet-only CLI keypair at ~/.config/solana/id.json..."
  mkdir -p "$HOME/.config/solana"
  solana-keygen new --no-bip39-passphrase --silent -o "$HOME/.config/solana/id.json"
fi

echo "==> [5/6] Installing AVM and Anchor CLI v${ANCHOR_VERSION} (idempotent)..."
export PATH="$HOME/.avm/bin:$PATH"
if ! command -v avm >/dev/null 2>&1; then
  cargo install --git https://github.com/coral-xyz/anchor avm --locked
fi
if ! avm list | grep -q "${ANCHOR_VERSION}"; then
  avm install "${ANCHOR_VERSION}"
fi
avm use "${ANCHOR_VERSION}"
anchor --version

echo "==> [6/6] Installing workspace Node dependencies..."
pnpm install --frozen-lockfile || pnpm install

echo ""
echo "Proofline Codespaces environment ready."
echo "Run 'pnpm verify:core' and 'cd onchain && anchor build && cargo test -p proofline' to verify."
