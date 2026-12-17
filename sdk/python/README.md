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

## Serve reads over MCP

```sh
# From the repository root with Rust installed
python -m pip install './sdk/python[mcp]'
```

The [MCP guide](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/python/mcp.md)
shows how to reuse the same typed functions and permissions over Streamable HTTP.
Keep writes in the app’s approval flow.
