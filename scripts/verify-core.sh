#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
command -v node >/dev/null || { echo "Node.js is required" >&2; exit 1; }
command -v tsc >/dev/null || { echo "TypeScript compiler (tsc) is required" >&2; exit 1; }
tsc -p packages/core/tsconfig.json
node --test packages/core/test/*.test.cjs
node scripts/verify-anchor-discriminators.mjs
