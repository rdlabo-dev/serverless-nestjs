# Agent Inside for Python

“A table for four tonight?” Give the model a typed function that looks up
available times. Your application supplies the model,
authorizes each operation and controls access to data. A Rust extension
handles shared turn decisions.

Use CPython 3.12+ on Linux (x86_64, arm64), macOS arm64 or Windows x86_64. The wheel includes
the native runtime.

```sh
# From the repository root with Rust installed
python -m pip install './sdk/python[chat]'
```

The `chat` extra includes HTTPX. Omit it for a custom provider.

```python
from agent_inside import Agent

def tables(guests: int) -> list[str]:
    """Find tables tonight"""
    if guests < 1:
        raise ValueError("Expected at least one guest")
    if guests > 6:
        return []
    return ["7 pm", "8 pm"] if guests <= 4 else ["8 pm"]

async def ask(model):
    agent = Agent(model=model, tools=[tables])
    return await agent.run("A table for four tonight?")
```

Expect 7 or 8 pm for four guests. Try six and only 8 pm is available.
See the [Python guide](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/python/README.md)
for model configuration and approval handling.

For follow-ups and recovery after a restart, use [a thread](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/python/conversations.md).
For a screen, pass a [typed output](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/python/api.md#structured-answers)
to `agent.run` and render `result.output` after completion. In a Starlette
route, [agent.handle](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/python/api.md#agenthandle)
serves JSON and SSE with the same public fields.

## Share tools over MCP

```sh
# From the repository root with Rust installed
python -m pip install './sdk/python[mcp]'
```

The [MCP guide](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/python/mcp.md)
shows how to reuse the same typed functions and permissions over Streamable HTTP.
Reads work without a journal. To [offer a change](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/python/mcp.md#offer-a-change),
bind a versioned action to a stable operation ID and durable journal.
The app verifies approval and commits the change. A client requesting
an approval check cannot authorize a write.
