#!/usr/bin/env bash
# Builds ../map/public/drop/drop.wasm. The path of this checkout never ends up in the file.
set -euo pipefail
cd "$(dirname "$0")/.."
home="$(cygpath -m "$HOME" 2>/dev/null || echo "$HOME")"; here="$(pwd -W 2>/dev/null || pwd)"
export RUSTFLAGS="--remap-path-prefix=$here=/u --remap-path-prefix=$home=/h --remap-path-prefix=$(cygpath -w "$here" 2>/dev/null || echo "$here")=/u --remap-path-prefix=$(cygpath -w "$home" 2>/dev/null || echo "$home")=/h -C target-feature=+simd128"
cargo build --profile web --target wasm32-unknown-unknown -p uni-drop
cp target/wasm32-unknown-unknown/web/uni_drop.wasm ../map/public/drop/drop.wasm
if grep -aqi "$(basename "$home")" ../map/public/drop/drop.wasm; then echo "a home folder name is in the wasm" >&2; exit 1; fi
node tools/engine-hash.mjs --write
ls -l ../map/public/drop/drop.wasm; sha256sum ../map/public/drop/drop.wasm
