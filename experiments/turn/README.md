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

## Use the installed Python wheel

Run `experiments/turn/.venv/bin/python -I experiments/turn/inventory.py` from
the repository root after the build. The [SQLite example](inventory.py)
uses a scripted provider and queries a local database for the actual counts.

```python
from agent_inside import Agent

async def compare(db, provider):
    def stock(sku: str) -> int:
        """Count bottles on hand by SKU."""
        return db.execute(
            "SELECT coalesce(sum(quantity), 0) FROM inventory WHERE sku = ?", (sku,)
        ).fetchone()[0]

    agent = Agent(provider, tools=[stock])
    return await agent.run("赤と白の在庫をそれぞれ教えて")
```

The private wheel supports synchronous and async functions. Required keyword
arguments can be str, bool or integers in the JavaScript safe range. Type
hints and docstrings produce the provider schema. Read results must be JSON
values. Use async functions for nontrivial I/O as sync functions run inline.

- `provider.generate(question, *, tools, history, promoted)` returns a
  `{"text":"..."}` or `{"calls":[{"name":"stock","args":{"sku":"red"}}]}`
  proposal. Each run has its own history of proposals, verdicts and results.
- `provider.review(question, proposal, *, tools, history)` reviews one call
  or answer. Supported call verdicts are `accept`, `retry` and `arguments`.
  The answer path only supports acceptance in this experiment.
- Register reads in `tools`. Register writes in `actions` and supply
  `approve(name, args)`. Only literal True permits dispatch. Otherwise the
  result is `confirmation_required` with no saved approval. The application
  enforces permissions and idempotency. A write returns its display string
  directly. Exceptions propagate without an automatic retry.

## Evidence

[Six synthetic cases](cases.json) run through both [existing replay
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
| Repeat a completed read | One lookup and one read review, then use the existing result |

Both reference paths check the user-facing text and usage. The Rust hosts
compare review targets, generated steps, executed calls, evidence and terminal
receipt or stop reason. The host owns localized error messages. Token totals
on the probe side are projections using the scripted charges in replay.mjs.
They test promotion and call counts, not pricing or a replacement ledger.

A negative control is to put the current call in the rejected set on
`retry` in an isolated copy. The fourth case must fail on both bindings.
A fixed final answer alone would miss this regression.

## Adoption decision

One Linux x86-64 run with Node 24 and CPython 3.12 produced 142,963 Wasm
bytes (56,030 gzip), 1,114,112 bytes of initial linear memory and a 237,338
byte wheel. Initialization is reported per run and includes compilation in
Node. There is no equivalent production Wasm cost today. This is a partial
loop, so comparing its speed with the full TypeScript agent would be misleading.

The sixth case exposed a second review of an already completed read.
The Rust turn now records successful calls and suppresses repeats before
review. This is the first candidate for removing a duplicated check from
[managed-tools.ts](../../packages/core/src/agent/managed-tools.ts) and
[structured-tools.ts](../../packages/core/src/agent/structured-tools.ts).
Both currently call `progress.completed` after validation. The matching
`observed` and rejected-argument rules live in
[progress.ts](../../packages/core/src/loop/progress.ts).

Keep those TypeScript checks until the replacement also covers transformed
inputs, signature equality, restored evidence, and a user redirect allowing
a fresh read. Keep host validation, application authorization and receipt
formatting in the hosts. This probe cannot replace the full turn loop.

The SQLite example does not measure live accuracy. No streaming, durable
approval, persisted history, recovery or billing is included. The JSON
exchange is internal. Retain the existing [conformance checks](../../test/README.md)
and measure a packaged replacement in a real consumer before adoption.
