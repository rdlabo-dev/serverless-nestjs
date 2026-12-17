# Python Agent API

Start with the [table lookup](README.md#ask-about-a-table) for a runnable example.
The signatures below apply to both [PyPI 0.2.0](https://github.com/rdlabo-dev/agent-inside/blob/v0.2.0/docs/python.md)
and the [source build](README.md#install-from-source). Usage fields differ by version.

## Agent

```python
from agent_inside import Agent

agent = Agent(model, reviewer=None, tools=(), actions=(), approve=None, contract_version=None)
```

Only `model` can be positional. Pass a [Chat Completions model](README.md#connect-a-chat-completions-model)
or a [custom provider](README.md#implement-the-provider). The model reviews proposals
by default. Pass `reviewer` to use a separate provider. `Agent(None)` can resume
a journal without inference and raises `TypeError` if generation is needed.

- `tools` registers [read functions](README.md#connect-application-code). Bind each to the caller’s authorized services.
- `actions` registers writes. Function names must be unique across both collections.
- `approve(name, args)` must return `True` for an unversioned write to run.
- With `contract_version` set to a nonempty string, every action takes a keyword-only
  `expected_version`. Use [`approve(pending)` and a journal](README.md#versioned-writes) to check the exact preview.

## Agent.run

```python
result = await agent.run(question, max_steps=5, routing=None, max_tokens=None,
                         journal=None, prior=(), max_parallel_reads=None,
                         steering=None, operation=None, budget=None,
                         on_event=None, run_id=None)
```

Pass a question as text. All other arguments are keyword-only.

| Option | Purpose |
| --- | --- |
| `prior` | Supply earlier `(question, answer)` pairs from this conversation. |
| `max_steps`, `max_tokens`, `max_parallel_reads` | Limit steps, token use and concurrent reads. Token accounting requires metered providers. |
| `routing`, `steering` | Configure model selection or supply corrections during a run. See the [binding protocol](../../runtime/README.md#use-the-installed-python-wheel). |
| `operation`, `journal` | Reuse the same operation ID and journal to [recover a lost response](../../runtime/README.md#recover-a-lost-write-response). |
| `budget` | Reserve and settle charges against an [application account](../../runtime/README.md#reserve-and-settle-a-private-test-account). |
| `on_event`, `run_id` | Observe progress and correlate events. A run ID identifies an invocation. Use `operation` for write recovery. |

## Agent.stream

Iterate with `async for event in agent.stream(question, **options)`. Use the same
options as `run` except `on_event`. Only `run.completed` carries the final
`event["result"]`. Closing the iterator cancels unfinished work.
See the [progress example](README.md#progress-and-independent-review).

## Result

Check `result.status` before displaying `result.text`. A pending confirmation
has status `interrupted` and `finish_reason` of `confirmation_required`.
For failures, inspect `finish_reason`, `error_code` and `retry_after_ms`.
Use `run_id` to correlate the result with progress events.

| Usage | PyPI 0.2.0 | Source build |
| --- | --- | --- |
| Input tokens | `result.input_tokens` | `result.usage.input_tokens` |
| Output tokens | `result.output_tokens` | `result.usage.output_tokens` |
| Total tokens | `result.total_tokens` | `result.usage.total_tokens` |
| Cost | `result.cost` | `result.usage.cost` |

A missing value (`None`) means the amount is unknown.
