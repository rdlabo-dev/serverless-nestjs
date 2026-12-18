# Use Agent Inside from Python

Ask “A table for four tonight?” and let your model call a Python
function to find out. Its type hints describe the input. Its docstring
tells the model when to call it.

[Try the Playground](https://docs.rdlabo.dev/projects/agent-inside/playground/)
with **Python** and **Mock model**. Select **5 guests** to see the available times
narrow to 8 pm. No installation or API key is needed.

## Ask about a table

Use CPython 3.12+ on Linux (x86_64, arm64), macOS arm64 or Windows x86_64.

```sh
# From the repository root with Rust installed
python -m pip install './sdk/python[chat]'
```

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
    thread = agent.start_thread()
    for question in ("A table for four tonight?", "For six?"):
        result = await thread.run(question)
        if result.finish_reason != "completed":
            raise RuntimeError(result.finish_reason)
        print(result.text)

asyncio.run(main())
```

Expect **7 or 8 pm** for four, then **8 pm** for six. The second question
uses the first exchange in the [thread](conversations.md). Change `guests <= 4` to `guests <= 6`
and run again. Both parties should now have the same choice.

Now replace the second question with “For six tomorrow?” The sample
only knows tonight’s times. Check that the answer explains this limit
and makes no claim about tomorrow. See [how review works](../architecture.md#the-turn-loop).

## Use it in your app

Replace the sample times with [a lookup scoped to the caller](tools.md).
Keep [each guest’s conversation](conversations.md) private. To let an external
assistant check the same times, [serve the lookup over MCP](mcp.md).

For a screen, [serve a typed result](api.md#agenthandle) over JSON or SSE.

A lookup never holds a table. To change a booking, [ask for approval](confirmation.md).
