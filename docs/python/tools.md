# Register typed functions

## Look up tables

Use the guest’s authorized venue for this request. The model supplies
the party size. Your app decides which restaurant to query.

```python
def tables(guests: int) -> list[str]:
    """Find tables tonight"""
    if guests < 1:
        raise ValueError("Expected at least one guest")
    return venue.find_tables(guests)
```

Pass `tools=[tables]` to `Agent` or [serve the same lookup over MCP](mcp.md).
The docstring describes the lookup and the type hint defines its input.
Register only functions the caller can use. Names must be unique.

## Preview a change

For “What would four cost?”, register a read that returns a quote without
saving anything. Bind `booking` to the guest’s selected reservation. For a
booking for two at ¥11,500, the service quotes ¥19,500 for four.

```python
def quote(guests: int) -> int:
    """Quote the total in yen for a different party size."""
    if guests < 1:
        raise ValueError("Expected at least one guest")
    return booking.quote(guests).total_jpy
```

For “Change it to three,” register a separate [action that requires approval](confirmation.md)
in `actions` and recheck access when saving.

## Define inputs

Use named parameters. The SDK accepts `str`, `bool`, safe integers, single-type
`Literal` values, lists and nonrecursive `TypedDict` objects. A nullable
parameter such as `sku: str | None` is still required. Give it a default of
`None` to allow omission. Validate business rules inside the handler.

## Read from a database

Pass an authorized SQLite connection and a [model](providers/README.md) to
`ask_stock`.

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

[Run the SQLite inventory example](examples.md) to see two reads in one turn.
