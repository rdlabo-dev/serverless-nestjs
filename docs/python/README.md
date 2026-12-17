# Use Agent Inside from Python

Ask “A table for four tonight?” and let your model call a Python
function to find out. Its type hints describe the input. Its docstring
tells the model when to call it.

## Ask about a table

Install the [PyPI release](https://pypi.org/project/agent-inside/0.2.0/)
in a CPython 3.12 environment on Linux x86_64 or macOS arm64.

```sh
python -m pip install --only-binary=agent-inside 'agent-inside[chat]==0.2.0'
```

For a checkout of this branch, [build from source](#install-from-source) with CPython 3.14+.

Save this as `first.py`. Set `OPENROUTER_API_KEY` and `OPENROUTER_MODEL`
on the server and choose a model that supports forced function selection
and `parallel_tool_calls`.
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

async def main():
    prior = []
    for question in ("A table for four tonight?", "For six?"):
        result = await agent.run(question, prior=prior)
        if result.finish_reason != "completed":
            raise RuntimeError(result.finish_reason)
        print(result.text)
        prior.append((question, result.text))

asyncio.run(main())
```

Expect **7 or 8 pm** for four, then **8 pm** for six. The second question
uses the first exchange in `prior`. Change `guests <= 4` to `guests <= 6`
and run again. Both parties should now have the same choice.

## Use it in your app

Replace the sample times with [a lookup scoped to the caller](tools.md).
Keep [conversation history](conversations.md) private. A lookup never holds a table.

| Task | Next step |
| --- | --- |
| Connect your own model | [Choose a connection](providers/README.md) |
| Share the lookup with an external assistant | [Serve reads over MCP](mcp.md) |
| Change a reservation | [Pause for approval](confirmation.md) |
| Check a lost response | [Run the offline examples](examples.md) |
| Look up options and return values | [Agent API](api.md) |

## Install from source

On macOS or Linux, use standard CPython 3.14 or later, `venv`,
stable Rust and a system linker. The [prompt catalog](../../runtime/src/prompts.json) ships with the Rust crate.
The stable ABI wheel supports 3.14 and 3.15. Free-threaded builds use a different ABI.
Building the wheel requires no Node.js or Wasm toolchain.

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
For chat and MCP together, install the same wheel with both extras. Use `[chat]` or `[mcp]` for just one.

```sh
set -- "$work"/wheels/*.whl
python -m pip install "$1[chat,mcp]"
```

## Upgrading

See the [0.2.0 guide](https://github.com/rdlabo-dev/agent-inside/blob/v0.2.0/docs/python.md)
for release details. Read token counts and cost from [`result.usage`](api.md#result)
on both versions. The source build removes the old top-level usage fields.

If you used the private `agent-inside-turn-probe` wheel, use a clean environment.
Both distributions provide the same `agent_inside` import.

For a source checkout that used `Agent(provider=connection)`, use `Agent(model=connection)`.
A positional model still works. Supply the model argument even when
reopening a journal. `Agent(None)` can recover without inference but
cannot generate a new model response.
