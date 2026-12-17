# Examples

Start with [a table for four](README.md) to use your own model.
For offline checks, install the Python package and run these commands from
the repository root. The examples use scripted model responses. The shared example needs the [MCP extra](mcp.md).

| Start with | Run from the repository root | What to look for |
| --- | --- | --- |
| [Inventory](../../examples/python/inventory.py) | `python -I examples/python/inventory.py` | Two reads return 12 red bottles and 4 white. |
| [Chat and MCP](../../examples/python/shared.py) | `python -I examples/python/shared.py` | Both return 7 or 8 pm for four guests. |
| [Recovery](../../examples/python/recovery.py) | `python -I examples/python/recovery.py` | A lost response is recovered after restart. SQLite contains one reservation. |

## Inspect a lookup

Change the red stock in the inventory fixture and rerun the example.
The [typed function](tools.md) queries the database for the count.
The scripted provider chooses the SKUs and formats the result.

## Inspect a recovery

The reservation commits before the handler raises an error. After restart,
the journal rejects a different request with the same ID. For the original
request it reads the receipt and prints `Reserved red.` without calling a model.

The example always approves its scripted request. For a real user decision,
[bind approval to a preview](confirmation.md).
