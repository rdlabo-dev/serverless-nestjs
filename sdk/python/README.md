# Agent Inside for Python

Use typed Python functions as tools. Your application supplies the model,
authorizes each operation and controls access to data. A Rust extension
handles shared turn decisions.

Install the wheel for CPython 3.12 on Linux x86-64 or Apple silicon macOS.
The wheel includes the native runtime. No Rust compiler or Node.js is
required.

```sh
python -m pip install --only-binary=agent-inside agent-inside
```

For the optional HTTPX Chat Completions adapter, install
`agent-inside[chat]`.

```python
from agent_inside import Agent

def stock(sku: str) -> int:
    """Count bottles in stock for a product."""
    return {"red": 12, "white": 4}.get(sku, 0)

def inventory_agent(model):
    return Agent(model=model, tools=[stock])
```

See the [Python guide](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/python.md)
for model configuration and approval handling. Try the
[offline SQLite example](https://github.com/rdlabo-dev/agent-inside/blob/main/examples/python/inventory.py)
without model credentials.
