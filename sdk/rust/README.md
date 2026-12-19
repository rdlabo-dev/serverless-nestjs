# Agent Inside for Rust (experimental)

Ask for current stock using an existing Rust lookup. The synchronous model
callback proposes a read, reviews it, then answers from the returned quantity.
The shared runtime validates calls and decides when to dispatch. A later
question reads fresh stock.

## Try it locally

From the repository root, use Rust 1.100.1 (edition 2024) on desktop.
The [inventory app](examples/inventory.rs) uses a scripted model and two
in-memory shops. No provider credentials are needed.

```sh
cargo run --locked --manifest-path sdk/rust/Cargo.toml --example inventory
```

Expect `Red bottles before sale: 12, after sale: 11`. The app selects the
authenticated shop, then binds its inventory to a tool. The other shop holds
99 bottles of the same SKU. The example checks the evidence at each model
callback and verifies the second shop's stock stays unchanged.

For a separate application, add a local path dependency to Cargo.toml.
Keep the sibling `runtime/` source at the same revision. Both crates are
unpublished. The runtime builds without its Python feature.

```toml
[dependencies]
agent-inside = { path = "../agent-inside/sdk/rust" }
serde_json = "1"
```

In the [example](examples/inventory.rs), replace `scripted_model` with your
generation and review callback and the in-memory lookup with your own read.
Use `.enabled(|| can_read())` for
mutable permissions and enforce record access in the lookup. A revoked
grant stops the run. Return only fields the model may see. The callback
receives the question, active tool definitions, runtime instructions or
review rubric, and projected evidence. Return only the proposal or verdict.

The read agent passes values directly to Rust. It does not serialize the
catalog or each receipt to text. The [shared scenarios](../../test/fixtures/tool-contract/agent-reads.v1.json)
and [SKU corrections](../../test/fixtures/tool-contract/argument-correction.v1.json)
check all six review verdicts, evidence and revocation through `Agent::run`.

## API comparison

| Task | [TypeScript](../../docs/typescript/README.md) | [Python](../../docs/python/README.md) | Rust |
| --- | --- | --- | --- |
| Register stock | `tool` with input and output schemas | Typed function | `Tool::read("stock", "sku", lookup)` with a JSON result |
| Ask twice | Create a thread with `startThread()`, then await `thread.run(...)` twice | Create a thread with `start_thread()`, then await `thread.run(...)` twice | Call `Agent::run` twice, each with a complete question |
| Read the answer | Await `thread.run`, check `finishReason`, read `text` | Await `thread.run`, check `finish_reason`, read `text` | Synchronous `Result<String, &'static str>` |
| Offer a write | Action with approval and preview | Versioned action with a journal | Host-managed low-level `Turn` only |

## Scope and lower-level turns

Compared with the [Python](../../docs/python/README.md) and
[TypeScript](../../docs/typescript/README.md) SDKs, this prototype covers
a smaller slice. `Agent` supports synchronous reads with one required
string parameter and the shared runtime step limit. It has no bundled provider,
streaming, thread storage, high-level actions, billing integration or MCP
adapter. The JSON protocol is private and may change.

For native replay, `Turn::open(steps, catalog_json)?` owns a single runtime
instance. Pass a receipt to `turn.step(receipt_json)?` to get an owned JSON
request string. Access requires a mutable borrow. `turn.close()` consumes the
handle, and ordinary drop also releases it. The [journal test](tests/workflow.rs)
checks a pending approval and resumes a claimed write through reconciliation.
A host must bind records to a principal, validate human consent, check current
permissions, claim atomically, and reconcile uncertain outcomes before retrying.

With the [shared fixtures](../../test/native/check.mjs) and generated Wasm
and TypeScript dependencies prepared, run `sh sdk/rust/check.sh runtime`
to compare every request with Wasm using the same receipt stream.

## Check the SDK

Install rustfmt and Clippy for the target toolchain and run
`cargo install cargo-arc --version 0.6.2 --locked --debug` for cycle checks.
Run `sh sdk/rust/check.sh` from the repository root to check formatting,
the module graph (including tests and re-exports), tests, the inventory
example and Clippy. Run `cargo fmt --manifest-path sdk/rust/Cargo.toml` to format.
