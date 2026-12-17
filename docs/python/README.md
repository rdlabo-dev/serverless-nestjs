# Use Agent Inside from Python

Ask “A table for four tonight?” and let your model call a Python
function to find out. Its type hints describe the input. Its docstring
tells the model when to call it.

## Choose an installation

For the example below, install the [PyPI release](https://pypi.org/project/agent-inside/0.2.0/)
in a CPython 3.12 environment on Linux x86_64 or macOS arm64.

```sh
python -m pip install --only-binary=agent-inside 'agent-inside[chat]==0.2.0'
```

See the [0.2.0 guide](https://github.com/rdlabo-dev/agent-inside/blob/v0.2.0/docs/python.md)
for the released API. For this branch, [build from source](#install-from-source)
in a fresh environment with standard CPython 3.14 or later. The stable ABI
wheel supports 3.14 and 3.15 on each platform. Free-threaded builds use a
different ABI. When upgrading, read token counts and cost from `result.usage`.

## Ask about a table

Save this as `first.py`. Set `OPENROUTER_API_KEY` and `OPENROUTER_MODEL`
on the server and choose a model that supports forced function selection.
Running `python first.py` makes **paid requests** for generation and review.

```python
import asyncio
import os
from agent_inside import Agent
from agent_inside.providers import openai_compatible

def tables(guests: int) -> list[str]:
    """Find tables tonight"""
    if guests < 1:
        raise ValueError("Expected at least one guest")
    if guests > 6:
        return []
    return ["7 pm", "8 pm"] if guests <= 4 else ["8 pm"]

model = openai_compatible(
    base_url="https://openrouter.ai/api/v1",
    api_key=os.environ["OPENROUTER_API_KEY"],
    model=os.environ["OPENROUTER_MODEL"],
)
agent = Agent(model=model, tools=[tables])
result = asyncio.run(agent.run("A table for four tonight?"))
if result.finish_reason != "completed":
    raise RuntimeError(result.finish_reason)
print(result.text)
```

Expect **7 or 8 pm**. Change four to six and run again for **8 pm**.
Each run here starts a new conversation. Replace the sample times with
`venue.find_tables(guests)` for the restaurant the caller can access.
The model supplies only the party size. For a database-backed tool, see
[how to connect application code](#connect-application-code).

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

With the `chat` extra installed, pass this model to `ask_stock` above.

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
See [Chat Completions](../typescript/providers/chat-completions.md) for limitations and costs.

Use `result.usage.input_tokens`, `output_tokens`, `total_tokens` and `cost`.
A missing count remains unknown. The per-invocation `result.run_id` is for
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
`result.usage.total_tokens` is unknown. See the [binding reference](../../runtime/README.md#use-the-installed-python-wheel)
for input types, verdicts, pricing, provider failures and prior turns.

Only register reads the caller may use. For writes, register `actions`
and supply an authenticated `approve(name, args)` callback. Only literal
`True` permits execution. Recheck permission at commit time. The application
owns persistence and idempotency. See [write recovery](../../runtime/README.md#recover-a-lost-write-response).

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

See the [journal protocol](../../runtime/README.md#resume-a-pending-approval)
and the [SQLite reservation tests](../../sdk/python/tests/test_agent.py).

## Try the examples locally

From the repository root, run these checks with the installed wheel and no model key.

- [Inventory](../../examples/python/inventory.py) · `python -I examples/python/inventory.py` reads two stock counts from SQLite.
- [Recovery](../../examples/python/recovery.py) · `python -I examples/python/recovery.py` resumes a reservation without repeating the write.

## Tool contract coverage

The [portable contract](../tool-contract.md) defines the shared behavior.
The Python `Agent` and the native journal replay the same
[approval fixtures](../../test/fixtures/tool-contract/approval.v1.json)
as TypeScript. See [versioned writes](#versioned-writes) for conditional updates.
For the journal protocol see the [Rust runtime](../../runtime/README.md).

### Moving between TypeScript and Python

If you used the private `agent-inside-turn-probe` wheel, use a clean environment.
Both distributions provide the same `agent_inside` import.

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

On macOS or Linux, start with CPython 3.14, `venv`,
stable Rust and a system linker. The [prompt catalog](../../runtime/src/prompts.json) ships with the Rust crate.
Building the wheel requires no TypeScript checkout, Node.js or Wasm toolchain.

```sh
git clone https://github.com/rdlabo-dev/agent-inside.git
cd agent-inside
work=$(mktemp -d)
python3.14 -m venv "$work/env"
. "$work/env/bin/activate"
python -m pip install maturin==1.16.0
cd sdk/python
maturin build --release --locked \
  --interpreter "$work/env/bin/python" --out "$work/wheels"
cd ../..
python -m pip install --no-index "$work"/wheels/*.whl
python -I examples/python/inventory.py
```

The last command prints `赤は12本、白は4本です。` (12 red bottles and 4 white).
The [SQLite example](../../examples/python/inventory.py) scripts the provider
and reads actual rows from an in-memory database. It makes no model calls.
For the optional HTTP client, install the same wheel with its `chat` extra.

```sh
set -- "$work"/wheels/*.whl
python -m pip install "$1[chat]"
```
