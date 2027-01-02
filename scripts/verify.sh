#!/usr/bin/env bash
# Local verification entry point for the Rust port.
# Runs formatting, clippy, tests, then Verus and Kani if available.
# Exits non-zero on the first failure. Not used in CI/GitHub Actions.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/rust"

echo "== cargo fmt =="
cargo fmt --all -- --check

echo "== cargo clippy =="
cargo clippy --workspace --all-targets -- -D warnings

echo "== cargo test =="
cargo test --workspace

echo "== verus (if available) =="
if command -v verus >/dev/null 2>&1; then
  # Placeholder: point verus at annotated crates once stage 2 lands.
  echo "verus found; no annotated targets yet"
else
  echo "verus not installed; skipping (install per docs/rust-port-plan.md §1)"
fi

echo "== kani (if available) =="
if command -v cargo-kani >/dev/null 2>&1; then
  cargo kani --workspace || { echo "kani failed"; exit 1; }
else
  if [ "$(uname -s)" = "Linux" ] && grep -qi microsoft /proc/version 2>/dev/null; then
    echo "kani not installed in WSL; skipping"
  else
    echo "kani not installed (native Windows unsupported; use WSL2); skipping"
  fi
fi

echo "ALL STAGES PASSED"