# Use Agent Inside from Python

Give `Agent(model=model, tools=[stock])` the lookup your application already
uses. Bind the database connection to the current user's store in your
server code. The model supplies the SKU. Your lookup controls which records
it can read and what the model sees in the result.

The shared Rust core checks proposed calls, decides when to retry and
selects evidence for the next step.

## Choose an installation

Before the first PyPI release, use the [source build](#install-from-source).
Once version 0.2.0 is available, use a fresh CPython 3.12 environment on
Linux x86_64 (manylinux) or macOS arm64. The wheel includes the Rust
extension. No compiler is required for a matching wheel.

```sh
python3.12 -m venv .venv
. .venv/bin/activate
python -m pip install --only-binary=:all: 'agent-inside==0.2.0'
python -I -c 'from agent_inside import Agent'
```

For Chat Completions, install `agent-inside[chat]==0.2.0` to include HTTPX.
If you used the private `agent-inside-turn-probe` wheel, start with a clean
environment because both distributions provide the same `agent_inside`
import. Pass `model=` when constructing `Agent`. Close streams explicitly
when exiting early and handle errors raised during close. Only the final
event contains a settled result.

## Tool contract coverage

The [portable contract](tool-contract.md) defines the shared behavior.
The Python `Agent` and the native journal replay the same
[approval fixtures](../test/fixtures/tool-contract/approval.v1.json)
as TypeScript. See [versioned writes](#versioned-writes) for conditional updates.
For the journal protocol see the [Rust runtime](../runtime/turn/README.md).

### Moving between TypeScript and Python

The 0.1.0 npm release had no public Python package. For a source checkout
that used `Agent(provider=connection)`, use `Agent(model=connection)`.
A positional model still works. Supply the model argument even when
reopening a journal. `Agent(None)` can recover without inference but
cannot generate a new model response.

| Task | TypeScript | Python |
| --- | --- | --- |
| Share a lookup | Register a Core read for chat and MCP | Pass a typed function in `tools`. The wheel does not serve MCP. |
| Limit access | Use catalog permissions or host-selected tools and check the target | Register only authorized functions and bind services to the caller |
| Explore a change | Grant a catalog preview or register `previewOf(action)` | Expose an authorized, side-effect-free lookup explicitly. Journal previews support approval. |
| Approve and recover | Use versioned execution, a locked store and business receipts | Use `contract_version`, a stable operation ID and the original journal |
| Continue a conversation | Use a thread | Supply prior context to `run` |

Keep outstanding operations with their original binding and storage.
Neither binding supplies a transaction across the host database and
an external service.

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

Use `Agent(model)` or `Agent(model=model)`. Replace the old `provider=` keyword with
`model=`. Pass `None` explicitly for recovery without a model. If a turn needs
generation, `Agent(None)` raises a `TypeError` at that point.

Pass an authorized database connection and your model to a function
like this one. The tool description and type hints become its schema.
Keep credentials and tenant selection inside your application.

```python
from agent_inside import Agent

async def ask_stock(db, model, question):
    def stock(sku: str) -> int:
        """Count bottles on hand for one SKU."""
        row = db.execute(
            "SELECT coalesce(sum(quantity), 0) FROM inventory WHERE sku = ?",
            (sku,),
        ).fetchone()
        return row[0]

    result = await Agent(model=model, tools=[stock]).run(question)
    if result.finish_reason != "completed":
        raise RuntimeError(result.finish_reason)
    return result.text
```

Use async handlers for network I/O. Synchronous handlers run inline.
Return JSON-compatible values and copy mutable buffers before returning.

## Connect a Chat Completions model

After installing the wheel, install the optional HTTP client with
`python -m pip install 'httpx>=0.27,<1'`. Only the providers module needs it.
For example, pass this model to `ask_stock` above.

```python
import os
from agent_inside.providers import openai_compatible

model = openai_compatible(
    base_url="https://openrouter.ai/api/v1",
    api_key=os.environ["OPENROUTER_API_KEY"],
    model=os.environ["OPENROUTER_MODEL"],
)
```

The model must support function calls and forced function selection.
Each review uses a separate request with the runtime rubric. Set
`reviewer="another-model-id"` to review with a different model on the same endpoint.
See [Chat Completions](providers/chat-completions.md) for limitations and costs.

Use `result.usage.input_tokens`, `output_tokens`, `total_tokens` and `cost`.
A missing count remains unknown. The original `result.total_tokens` and
`result.cost` remain available. The per-invocation `result.run_id` is for
correlation only. Use the existing operation identity for write recovery.

## Progress and independent review

For separate endpoints, pass two providers to `Agent(model=primary, reviewer=judge)`.
Only send conversation and evidence to an authorized reviewer. To reuse HTTP
connections, pass `client=` with an application-owned `httpx.AsyncClient` to
`openai_compatible`. Close that client in the application after all runs finish.
Without a client the adapter creates and closes one per request.

```python
async def ask(model, reviewer, question):
    agent = Agent(model=model, reviewer=reviewer)
    async for event in agent.stream(question):
        if event["type"] == "run.completed":
            result = event["result"]
            if result.status == "completed":
                return result.text
            raise RuntimeError(result.error_code or result.status)
```

Only the final stream event contains the settled result. Earlier events expose
progress metadata. Use `contextlib.aclosing` if you may exit iteration early.
Python task cancellation still raises `CancelledError`. Pass a trusted opaque
`run_id` again when correlating a recovered run. Keep operation identity separate.
The detailed `finish_reason` remains available. `status` uses the same categories
as TypeScript’s `finishReason`, including `interrupted` for confirmation and
`error` for provider failures. Check `error_code` and `retry_after_ms` for details.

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

## Versioned writes

Set `contract_version` to bind every action on this agent to the preview
the user approved. Each action accepts a keyword-only `expected_version`
from the runtime. The model supplies only the business arguments.

```python
async def update_reservation(reservation_id: str, guests: int, *, expected_version: str):
    return await reservations.update_if_current(
        reservation_id, guests, expected_version, operation_id
    )

agent = Agent(model, actions=[update_reservation], contract_version="1", approve=approve)
result = await agent.run(question, operation=operation_id, journal=journal)
```

Bind the repository and journal to the authenticated caller and one stable
operation ID. Run again with the same question, ID and journal to resume.
If you supply a budget, give it a stable, nonempty `scope` string that
identifies the account and billing policy. Changing, removing or adding
a scope prevents approval and reconciliation of an existing operation.

- `journal.preview(name, args)` reads the current revision, summary and changes.
- `approve(pending)` checks consent for that exact record. Return `False` to
  defer and let `journal.pending(record)` persist the request. On approval,
  return the record under `approved` with current `authorized`, `valid` and
  `revision` facts. A changed preview requires new consent.
- `journal.claim(record)` rechecks permission and expiry, atomically claims
  the operation and returns the acquired record under `claimed` with those
  same facts. Return `False` if the claim fails.
- Recheck permission at commit. Store the receipt with the update. Return
  a string on success or `{"status": "version_conflict"}` if the conditional
  update failed. Start a new operation for a confirmed conflict. If the
  response is lost, `journal.load()` must return the saved claim so
  `journal.reconcile(call)` can look up the receipt without another write.

See the [journal protocol](../runtime/turn/README.md#resume-a-pending-approval)
and the [SQLite reservation tests](../runtime/turn/test_agent.py).
