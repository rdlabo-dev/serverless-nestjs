# Agent Inside for Rust (experimental)

Ask for current stock using an existing Rust lookup. The synchronous model
callback proposes a read, reviews it, then answers from the returned quantity.
The shared runtime validates calls and decides when to dispatch. A later
question reads fresh stock.

## Try it locally

The experimental target is Rust 1.100.1 (edition 2024) on desktop.
Use the full repository checkout with rustfmt and Clippy. The PR check runs
`cargo fmt --check`, tests and Clippy with warnings denied for all SDK targets.
Run `cargo fmt --manifest-path sdk/rust/Cargo.toml` to apply formatting.
Install the repository's cycle checker with
`cargo install cargo-arc --version 0.6.2 --locked --debug` for development.
Run `sh sdk/rust/check.sh` from the repository root. It checks the SDK
module graph, including [protocol types](src/protocol.rs), tests and re-exports. The
[stock test](tests/workflow.rs) reads 12, the app changes its count to 11,
and the next run returns 11. No provider credentials are needed.

For a separate application, add a local path dependency to Cargo.toml.
Keep the sibling `runtime/` source at the same revision. Both crates are
unpublished. The runtime builds without its Python feature.

```toml
[dependencies]
agent-inside = { path = "../agent-inside/sdk/rust" }
serde_json = "1"
```

```rust
use agent_inside::{Agent, Reply, Tool};
use serde_json::{Value, json};

fn stock(sku: &str) -> Reply {
    match sku {
        "red" => Ok(json!(12)),
        _ => Err("unknown SKU"),
    }
}

// Scripted provider for this one question.
fn model(_: &str, request: &Value) -> Reply {
    let quantity = &request["evidence"][0]["result"];
    if let Some(proposal) = request.get("review") {
        let expected = if quantity.is_null() {
            json!({"name":"stock", "args":{"sku":"red"}})
        } else {
            json!({"text":quantity.to_string()})
        };
        return Ok(json!(if proposal == &expected { "accept" } else { "retry" }));
    }
    if quantity.is_null() {
        return Ok(json!({"calls":[{"name":"stock", "args":{"sku":"red"}}]}));
    }
    Ok(json!({"text":quantity.to_string()}))
}

fn main() -> Result<(), &'static str> {
    let mut agent = Agent::new(model, [Tool::read("stock", "sku", stock)]);
    assert_eq!(agent.run("Red stock?")?, "12");
    Ok(())
}
```

Bind a lookup to the caller's store. Use `.enabled(|| can_read())` for
mutable permissions and enforce record access in the lookup. A revoked
grant stops the run. Return only fields the model may see. The callback
receives the question, active tool definitions, runtime instructions or
review rubric, and projected evidence. Return only the proposal or verdict.

The read agent passes values directly to Rust. It does not serialize the
catalog or each receipt to text. The [shared scenarios](../../test/fixtures/tool-contract/agent-reads.v1.json)
check all six review verdicts, evidence and revocation through `Agent::run`.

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
