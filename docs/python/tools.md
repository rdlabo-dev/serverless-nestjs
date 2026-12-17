# Register typed functions

Pass reads in `tools` and [writes that require approval](confirmation.md) in
`actions`. Register only functions the caller can use. Names must be unique.
The model supplies business arguments. Your app selects the account and database.

For chat and MCP together, [select reads for each request](mcp.md) with the same permission rules.

## Read from a database

Pass an authorized SQLite connection and a [model](providers/README.md) to
`ask_stock`. The tool’s docstring describes the lookup and its type hints define the input.

```python
from agent_inside import Agent

async def ask_stock(db, model, question):
    def stock(sku: str) -> int:
        """Count bottles on hand for one SKU."""
        row = db.execute(
            "SELECT coalesce(sum(quantity), 0) FROM inventory WHERE sku = ?",
            (sku,),
        ).fetchone()
        return row[0]

    result = await Agent(model=model, tools=[stock]).run(question)
    if result.finish_reason != "completed":
        raise RuntimeError(result.finish_reason)
    return result.text
```

Use async handlers for network I/O. Synchronous handlers run inline.
Return JSON-compatible values and copy mutable buffers before returning.

## Define inputs

Use named parameters. The SDK accepts `str`, `bool`, safe integers, single-type
`Literal` values, lists and nonrecursive `TypedDict` objects. A nullable
parameter such as `sku: str | None` is still required. Give it a default of
`None` to allow omission. Validate business rules inside the handler.

## Preview a change

For “What would four cost?”, register a read that returns a quote without
saving anything. Check access to the booking in that lookup. Register a
separate action for a confirmed change and recheck access when saving.

[Run the SQLite inventory example](examples.md) to see two reads in one turn.
