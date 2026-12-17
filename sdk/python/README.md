# Agent Inside for Python

“A table for four tonight?” Give the model a typed function that looks up
available times. Your application supplies the model,
authorizes each operation and controls access to data. A Rust extension
handles shared turn decisions.

On Linux x86_64 or macOS arm64, use CPython 3.12 for the published
0.2.0 wheel. It includes the native runtime.

```sh
python -m pip install --only-binary=agent-inside 'agent-inside[chat]==0.2.0'
```

The `chat` extra includes HTTPX. Omit it for a custom provider.
For this checkout on CPython 3.14+, [build from source](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/python/README.md#install-from-source).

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
for model configuration and approval handling. Try the
[offline SQLite example](https://github.com/rdlabo-dev/agent-inside/blob/main/examples/python/inventory.py)
without model credentials.

## Serve reads over MCP

The [MCP guide](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/python/mcp.md)
shows how to reuse the same typed functions and permissions over Streamable HTTP.
Install the optional `mcp` extra from this checkout. The 0.2.0 PyPI release supports
chat only. Keep writes in the app's approval flow.
