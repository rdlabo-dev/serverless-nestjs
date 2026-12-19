# Python Agent API

Start with the [table lookup](README.md#ask-about-a-table) for a runnable example.
Browse the [generated API index](reference.md) for all public imports.

## Agent

```python
from agent_inside import Agent

agent = Agent(model, tools=(),
              approve=None, contract_version=None)
```

Only `model` can be positional. Pass a [Chat Completions model](providers/README.md)
or a [custom provider](providers/README.md#implement-the-provider). The provider's `review` method checks proposals. `Agent(None)` can resume
a journal without inference and raises `TypeError` if generation is needed.

- `tools` registers [read functions](tools.md), writes and drafts together. Bind each to the caller’s authorized services.
- Set `enabled` on `@tool`. The predicate receives the private context and can be sync or async. Return literal `True` to expose the tool and permit dispatch. Check access to the specific record in the handler.
- Plain functions are reads. Mark writes with `@tool(kind=ToolKind.ACTION)` and [drafts](tools.md#draft-a-change) with `@tool(kind=ToolKind.PROPOSAL)`. Each name must be unique.
- `agent.threads(store)` returns a new agent for [durable threads](conversations.md#recover-after-a-restart) with host locking.
- `approve(name, args)` must return `True` for an unversioned write to run.
- With `contract_version` set to a nonempty string, every action takes a keyword-only
  `expected_version`. Use [`approve(pending)` and a journal](confirmation.md) to check the exact preview.

## Agent.run

```python
result = await agent.run(question, context=None, instructions=None, output=None,
                         max_steps=None, max_tokens=None,
                         journal=None, prior=(), max_parallel_reads=None,
                         steering=None, operation=None, budget=None,
                         on_event=None, run_id=None)
```

Pass a question as text. All other arguments are keyword-only.

| Option                                          | Purpose                                                                                                                         |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `context`                                       | Host services for this run. A keyword-only `context` parameter on a tool, preview or approval callback receives this value.     |
| `instructions` | Trusted text for generation and review on this turn only. Keep private services in `context`. |
| `output`                                        | A [public result type](tools.md#validate-a-read-result) for the final model answer.                                             |
| `prior`                                         | Supply earlier `(question, answer)` pairs from this conversation.                                                               |
| `max_steps`, `max_tokens`, `max_parallel_reads` | Limit steps, token use and concurrent reads. Token accounting requires metered providers.                                       |
| `steering`                                      | Supply corrections during a run. See the [binding protocol](../../runtime/README.md#use-the-installed-python-wheel).            |
| `operation`, `journal`                          | Reuse the same operation ID and journal to [recover a lost response](../../runtime/README.md#recover-a-lost-write-response).    |
| `budget`                                        | Reserve and settle charges against an [application account](../../runtime/README.md#reserve-and-settle-a-private-test-account). |
| `on_event`, `run_id`                            | Observe progress and correlate events. A run ID identifies an invocation. Use `operation` for write recovery.                   |

A turn defaults to five generation attempts, including drafts, corrections
and transport retries. Set `max_steps=0` to skip model calls. A saved
approval can still resume. The maximum is `2**32 - 1`.

## Parallel reads

A model step allows one read by default. If you relied on the previous
two-read default, pass `max_parallel_reads=2` to `agent.run()`. Use a
positive integer up to `2**53 - 1` and choose a limit your services can
handle. Only independent reads can run together. The runtime checks the
entire batch before dispatch. An oversized batch consumes a step and
executes nothing.

## Structured answers

```python
from typing import TypedDict

class StockCard(TypedDict):
    sku: str
    available: int

async def inventory_card(agent, shop):
    result = await agent.run("How many red bottles?", context=shop, output=StockCard)
    return result.output
```

The model receives JSON instructions. Invalid JSON or a schema mismatch
uses the remaining step and token allowance to request a correction.
The model reviews tool calls before dispatch. Ordinary replies skip model review. On exhaustion, check `finish_reason`. The invalid answer never enters
history. If you previously caught `ValueError` to retry a malformed model
answer, remove that retry loop. A successful model answer keeps its JSON
in `text` and its parsed value in `output`. Approval interruptions and
application write receipts have no structured model answer. A declined
write returns a host notice in `text` and leaves `output` as `None`. Check the
finish reason. Shape validation alone does not verify a business fact.

Use [a thread](conversations.md) to carry completed answers into later turns.

## Agent.run_streamed

Iterate with `async for event in agent.run_streamed(question, **options)`. Use the same
options as `run` except `on_event`. Only `run.completed` carries the final
`event["result"]`. Closing the iterator cancels unfinished work.
See the [progress example](providers/README.md#progress-and-independent-review).

## Agent.handle

With Starlette installed, return `await agent.handle(request, context=shop)`
from an authenticated POST route. Send a JSON object with just a `message`
string. The adapter rejects bodies over 1 MiB and extra fields. Choose SSE
with `Accept: text/event-stream`. Only the final event contains the answer.

For a typed result, supply `output` and a synchronous `serialize` function
that selects a public dictionary. The [inventory example](../../examples/python/screen.py)
demonstrates the same stock card in both formats. To render a draft, pass
`serialize_proposal=lambda draft: draft["args"]` only when every argument is
public. Otherwise select individual fields. By default no draft values
leave the server. Authentication, rate limits
and app-specific request parsing belong to the host. Use `run` or `run_streamed`
directly for a custom request body.

## Result

Check `result.status` before displaying `result.text`. A pending confirmation
has status `interrupted` and `finish_reason` of `confirmation_required`.
For failures, inspect `finish_reason`, `error_code` and `retry_after_ms`.
Use `run_id` to correlate the result with progress events.

Read `input_tokens`, `output_tokens`, `total_tokens` and `cost` from
`result.usage`. Each entry in `result.usage.calls` records a stage, tokens
and USD as a decimal string when known. `result.trace` contains ordered
runtime events. Keep these server-side. A missing value (`None`) means the amount is unknown.
