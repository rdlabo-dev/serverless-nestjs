# Agent Inside for Python

“A table for four tonight?” Give the model a typed function that looks up
available times. Your application supplies the model,
authorizes each operation and controls access to data. A Rust extension
handles shared turn decisions.

Install the wheel for CPython 3.14+ on Linux x86-64 or Apple silicon macOS.
The wheel includes the native runtime. No Rust compiler or Node.js is
required.

```sh
python -m pip install --only-binary=agent-inside agent-inside
```

For the optional HTTPX Chat Completions adapter, install
`agent-inside[chat]`.

```python
from agent_inside import Agent

def tables(guests: int) -> list[str]:
    """Find tables for tonight."""
    if guests < 1 or guests > 6:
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
