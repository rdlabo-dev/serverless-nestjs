#!/bin/sh
set -eu
cd "$(dirname "$0")/../../runtime"
cmp ../LICENSE ../sdk/python/LICENSE
cargo fmt --check
cargo test --locked
cargo build --locked --release --target wasm32-unknown-unknown
cd ../eval/turn
wasm-bindgen ../../runtime/target/wasm32-unknown-unknown/release/turn_probe.wasm --target web --out-dir dist
echo '{"type":"module","private":true}' > dist/package.json
(cd ../../sdk/python && maturin build --locked --release --out ../../eval/turn/dist/python --interpreter python3)
../../node_modules/.bin/tsc --skipLibCheck --noEmit --strict --allowImportingTsExtensions --resolveJsonModule --module preserve --target es2022 host.ts
python3 -m venv .venv
wheel=$(python3 -c 'from bundle import built_wheel; print(built_wheel())')
.venv/bin/python -m pip install --force-reinstall --no-index "$wheel"
.venv/bin/python -I ../../sdk/python/tests/test_agent.py
.venv/bin/python -I ../../sdk/python/tests/test_journeys.py
.venv/bin/python -I ../../sdk/python/tests/test_openai_compatible.py
.venv/bin/python -I intent_sources.py
.venv/bin/python -I ../../examples/python/recovery.py
node compare.mjs
node --test assessment.test.mjs budget.test.mjs grading.test.mjs rejection.test.mjs workers.test.mjs worker-schema.test.mjs stream.test.mjs access.test.mjs
