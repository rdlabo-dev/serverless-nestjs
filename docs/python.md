# Use Agent Inside from Python

Register typed Python functions with `agent_inside.Agent` and supply a
provider for generation and review. The shared Rust core checks proposed
calls, decides when to retry and selects evidence for the next step.

The Python binding is available from this checkout as a private wheel.
There is no published PyPI release or bundled model client. The interface
can change during migration.

## Tool contract coverage

The [portable contract](tool-contract.md) defines the shared behavior.
The native journal and the low-level Python binding replay the same
[approval fixtures](../test/fixtures/tool-contract/approval.v1.json)
as TypeScript. The high-level Python `Agent` still uses the host approval
callback described below. It does not expose the TypeScript preview API.
For the journal protocol see the [Rust runtime](../runtime/turn/README.md).

## Install from source

On macOS or Linux, start with CPython 3.12, `venv`,
stable Rust and a system linker. Keep the full checkout because Rust embeds
the [prompt catalog](../packages/core/src/loop/prompts.ts). This build
needs no Node.js, npm or Wasm toolchain.

```sh
git clone https://github.com/rdlabo-dev/agent-inside.git
cd agent-inside
work=$(mktemp -d)
python3.12 -m venv "$work/env"
. "$work/env/bin/activate"
python -m pip install maturin==1.16.0
maturin build --release --locked --manifest-path runtime/turn/Cargo.toml \
  --interpreter "$work/env/bin/python" --out "$work/wheels"
python -m pip install --no-index "$work"/wheels/*.whl
python -I runtime/turn/inventory.py
```

The last command prints `赤は12本、白は4本です。` (12 red bottles and 4 white).
The [SQLite example](../runtime/turn/inventory.py) scripts the provider
and reads actual rows from an in-memory database. It makes no model calls.
For another environment, install the wheel with a matching Python version,
operating system and architecture.

## Connect application code

Pass an authorized database connection and your provider to a function
like this one. The tool description and type hints become its schema.
Keep credentials and tenant selection inside your application.

```python
from agent_inside import Agent

async def ask_stock(db, provider, question):
    def stock(sku: str) -> int:
        """Count bottles on hand for one SKU."""
        row = db.execute(
            "SELECT coalesce(sum(quantity), 0) FROM inventory WHERE sku = ?",
            (sku,),
        ).fetchone()
        return row[0]

    result = await Agent(provider, tools=[stock]).run(question)
    if result.finish_reason != "completed":
        raise RuntimeError(result.finish_reason)
    return result.text
```

Use async handlers for network I/O. Synchronous handlers run inline.
Return JSON-compatible values and copy mutable buffers before returning.

## Implement the provider

Both methods can be synchronous or asynchronous. Your adapter calls the
model and converts its response into Python values.

- `generate(question, *, tools, history, tier, system)` receives the offered
  tools keyed by name. Map `tier` to your model and pass the instructions,
  conversation and tools to it. Return a proposal such as
  `{"calls": [{"name": "stock", "args": {"sku": "red"}}]}` or
  `{"text": "12 red bottles"}`. The runtime executes accepted calls and
  supplies their results in `history` on the next generation.
- `review(question, proposal, *, tools, history, rubric)` receives **one**
  call (`{"name": "stock", "args": {"sku": "red"}}`) or an answer
  (`{"text": "..."}`). Check it against the question, rubric and evidence.
  Return `"accept"` or a correction verdict such as `"retry"`. Reserve
  `"arguments"` for calls. The SQLite example always accepts its fixed
  proposals. A live adapter needs an independent review.

For a token limit, wrap each generation and review in
`Metered(value, tokens)` from `agent_inside`. Without complete counts,
`result.total_tokens` is unknown. See the [binding reference](../runtime/turn/README.md#use-the-installed-python-wheel)
for input types, verdicts, pricing, provider failures and prior turns.

Only register reads the caller may use. For writes, register `actions`
and supply an authenticated `approve(name, args)` callback. Only literal
`True` permits execution. Recheck permission at commit time. The application
owns persistence and idempotency. See [write recovery](../runtime/turn/README.md#recover-a-lost-write-response).
