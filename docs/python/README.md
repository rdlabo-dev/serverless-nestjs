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
Keep [each guest’s conversation](conversations.md) private. To let an external
assistant check the same times, [serve the lookup over MCP](mcp.md) from a source build.

A lookup never holds a table. To change a booking, [ask for approval](confirmation.md).

## Install from source

Use standard CPython 3.14+ on Linux or macOS with stable Rust and a system
linker. The stable ABI wheel supports 3.14 and 3.15. Free-threaded builds use
a different ABI. In a fresh virtual environment, run these commands from
the repository root.

```sh
python -m pip install './sdk/python[chat,mcp]'
python -I examples/python/shared.py
```

Chat and MCP both print `7 pm or 8 pm` without a model call. For chat alone,
install `./sdk/python[chat]`. See the [API reference](api.md) for upgrade notes.
