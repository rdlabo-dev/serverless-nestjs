#!/bin/sh
set -eu
cd "$(dirname "$0")"
cargo fmt --check
cargo test --locked
cargo build --locked --release --target wasm32-unknown-unknown
wasm-bindgen target/wasm32-unknown-unknown/release/turn_probe.wasm --target web --out-dir dist
echo '{"type":"module","private":true}' > dist/package.json
maturin build --locked --release --out dist --interpreter python3
../../node_modules/.bin/tsc --skipLibCheck --noEmit --strict --resolveJsonModule --module preserve --target es2022 host.ts
python3 -m venv .venv
.venv/bin/python -m pip install --force-reinstall --no-index dist/*.whl
node compare.mjs
