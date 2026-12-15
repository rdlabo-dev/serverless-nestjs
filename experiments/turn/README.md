# Can two hosts share turn decisions?

This is a private, offline experiment outside the npm workspaces. Keep shipping
the TypeScript runtime. The question is whether a local Python tool can get
the same decisions without copying retry and dispatch policy into Python.

## Reproduce

After `npm ci` at the root, the reference check only needs Node:

```sh
node experiments/turn/baseline.mjs
```

For the comparison use Linux, Node 22.23.3 or newer, Python 3.12 with venv,
and stable Rust with rustfmt. Install the build tools in a disposable environment.

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.105 --locked
python3 -m pip install maturin==1.16.0
sh experiments/turn/build.sh
```

The script checks Rust and TypeScript, compiles Wasm, builds a wheel, installs
it offline into a separate virtual environment, and runs the comparison.
Use a separate Cargo target directory for each checkout. No npm package loads
this code and neither the wheel nor the Wasm module is published.

## Evidence

[Five synthetic cases](cases.json) run through both [existing replay
adapters](../../eval/replay.mjs), a TypeScript host on Node and workerd,
and Python async functions. The Rust implementation decides when to request
a generation, review one candidate, dispatch an accepted group or stop.
The hosts supply scripted proposals and verdicts. Only host tools touch
the synthetic inventory.

| Case | Required observation |
| --- | --- |
| Correct the SKU | Only the corrected read runs |
| Reject the second read, then correct the pair | No partial dispatch, then two results in proposal order |
| Reserve | One write, host receipt, no more generation |
| Retry | The same read can be reconsidered |
| Repeat a rejected argument at the step limit | No execution, no second review, exhausted budget |

Both reference paths check the user-facing text and usage. The Rust hosts
compare review targets, generated steps, executed calls, evidence and terminal
receipt or stop reason. The host owns localized error messages. Token totals
on the probe side are projections using the scripted charges in replay.mjs.
They test promotion and call counts, not pricing or a replacement ledger.

A negative control is to put the current call in the rejected set on
`retry` in an isolated copy. The fourth case must fail on both bindings.
A fixed final answer alone would miss this regression.

## Adoption decision

One Linux x86-64 run with Node 24 and CPython 3.12 produced 140,253 Wasm
bytes (55,289 gzip), 1,114,112 bytes of initial linear memory and a 234,239
byte wheel. Initialization is reported per run and includes compilation in
Node. There is no equivalent production Wasm cost today. This is a partial
loop, so comparing its speed with the full TypeScript agent would be misleading.

Keep the experiment out of the default path. It demonstrates shared decisions
for one read and one pre-approved action with validated fixture inputs. It
does not yet support arbitrary tool definitions, a live provider, approval
storage, cancellation, streaming, history, or recovery. Strings, JSON number
semantics and cross-language signatures need a contract before using arbitrary
inputs. The JSON exchange here is internal and disposable.

Before replacing any production code, demonstrate a real embedded Python use
case, name the TypeScript rules that can be deleted, and measure a packaged
replacement in the same application. Preserve the existing
[conformance checks](../../test/README.md) and test live behavior separately.
Stop if consumers need extra configuration, either host duplicates policy,
or observable behavior regresses.
