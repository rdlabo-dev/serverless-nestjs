# Choose a connection

Keep the [same tools](../tools.md) when you switch models. Use the Chat
Completions adapter for a compatible endpoint or implement `generate` and
`review` for your own transport.

## Connect a Chat Completions model

[Install the `chat` extra](../README.md) and set `OPENROUTER_API_KEY` and
`OPENROUTER_MODEL` on the server. Pass the connection to `Agent(model=model, tools=[tables])`
as in the [table lookup](../README.md). Live requests may incur charges.

```python
import os
from agent_inside.providers import openai_compatible

model = openai_compatible(
    base_url="https://openrouter.ai/api/v1",
    api_key=os.environ["OPENROUTER_API_KEY"],
    model=os.environ["OPENROUTER_MODEL"],
)
```

The model must support function calls, forced function selection
and `parallel_tool_calls=False`.
Each review uses a separate request with the runtime rubric. Set
`reviewer="another-model-id"` to review with a different model on the same endpoint.
Use a trusted HTTPS API root including the version. The adapter appends `/chat/completions`.

See [result fields and usage](../api.md#result) for token counts and cost.

## Progress and independent review

For separate endpoints, bind generation and review to their respective providers.
Only send conversation and evidence to an authorized reviewer. To reuse HTTP
connections, pass `client=` with an application-owned `httpx.AsyncClient` to
`openai_compatible`. Close that client in the application after all runs finish.
Without a client the adapter creates and closes one per request.

```python
from agent_inside import Agent

async def ask(model, reviewer, question):
    class Provider:
        generate = model.generate
        review = reviewer.review

    agent = Agent(Provider())
    async for event in agent.run_streamed(question):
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
Check `status` for `interrupted` when confirmation is needed or `error` for
provider failures. The detailed `finish_reason` remains available. Check `error_code` and `retry_after_ms` for details.

## Implement the provider

Both methods can be synchronous or asynchronous. Your adapter calls the
model and converts its response into Python values. Per-turn host
instructions are included in `system` and in `rubric["instructions"]`.
Keep them separate from user messages.

- `generate(question, *, tools, history, tier, system)` receives the offered
  tools keyed by name. Declare an optional keyword-only `max_parallel_reads`
  parameter to receive the runtime limit. The built-in Chat Completions
  adapter requests serial calls when the limit is one. Map `tier` to your model and pass the instructions,
  conversation and tools to it. Return a proposal such as
  `{"calls": [{"name": "stock", "args": {"sku": "red"}}]}` or
  `{"text": "12 red bottles"}`. The runtime executes accepted calls and
  supplies their results in `history` on the next generation.
- `review(question, proposal, *, tools, history, rubric)` receives **one**
  call (`{"name": "stock", "args": {"sku": "red"}}`) or an answer
  (`{"text": "..."}`). Check it against the question, rubric and evidence.
  The `tools` mapping contains only the current offer. Annotated reads include
  `outputSchema`. Return `"accept"` or a correction verdict such as `"retry"`. Reserve
  `"arguments"` for calls. A live adapter needs an independent review.

For tier selection, a provider can implement `classify(question)`. The runtime
skips classification during recovery and when the turn has no remaining budget.
Set static tier prices on `provider.rates`.

For a token limit, wrap each classification, generation and review in
`Metered(value, tokens)` from `agent_inside`. Without complete counts,
the total token count is unknown. See the [binding reference](../../../runtime/README.md#use-the-installed-python-wheel)
for input types, verdicts, pricing, provider failures and prior turns.
