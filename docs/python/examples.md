# Examples

Inventory and recovery work with the [base installation](README.md).
For chat and MCP together, install the [MCP extra](mcp.md).
For the inventory screen, run `python -m pip install starlette httpx2`.
These examples use scripted responses and need no API key.

| Start with | Run from the repository root | What to look for |
| --- | --- | --- |
| [Chat and MCP](../../examples/python/shared.py) | `python -I examples/python/shared.py` | Read public hours, fetch a prompt and check that chat and MCP both return 7 or 8 pm. |
| [Durable thread](../../examples/python/thread.py) | `python -I examples/python/thread.py` | SQLite reopens after a connection failure. The next turn remembers four seats. |
| [Inventory](../../examples/python/inventory.py) | `python -I examples/python/inventory.py` | Two reads return 12 red bottles and 4 white. |
| [Inventory screen](../../examples/python/screen.py) | `python -I examples/python/screen.py` | JSON and SSE return the same card for an authenticated shop. Requires Starlette and httpx2. |
| [Recovery](../../examples/python/recovery.py) | `python -I examples/python/recovery.py` | A lost response is recovered after restart. SQLite contains one reservation. |

## Inspect a lookup

Change the red stock in the inventory fixture and rerun the example.
The typed function queries the database for the count.
The scripted provider chooses the SKUs and formats the result.

## Inspect a recovery

The reservation commits before the handler raises an error. After restart,
the journal rejects a different request with the same ID. For the original
request it reads the receipt and prints `Reserved red.` without calling a model.

The example always approves its scripted request. For a real user decision,
[bind approval to a preview](confirmation.md).
