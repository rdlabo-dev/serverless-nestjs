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
The docstring describes the lookup and the parameter types define its input. The return type defines the public result.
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

## Validate a read result

Read results support the input types plus finite `float` measurements and
`dict[str, T]` collections of public values. For example,
`-> list[str]` checks each time returned by `tables`. Use a `TypedDict` to
declare public fields. Select those fields in the function. Unexpected
fields cause validation to fail before a result reaches the model or MCP.
Chat raises `ValueError` and MCP returns a tool error.

Before sharing an existing function, check the whole return annotation.
MCP clients can see every declared field name, including optional fields,
and every `Literal` choice even when no matching records are returned.
Use a dedicated public type when an internal record contains private fields.

```python
from typing import TypedDict

class PublicStock(TypedDict):
    available: int
    price: float

def stock(sku: str) -> PublicStock:
    """Check availability and price."""
    row = inventory.get(sku)
    return {"available": row.available, "price": row.price}
```

For a fixed record previously annotated as `dict` or `dict[str, Any]`,
declare the public fields as above. For a collection such as per-store
counts, use `dict[str, int]` only if every key and count can be disclosed.
An unsupported annotation can prevent the whole MCP catalog from loading.

A function with no parameters accepts only empty arguments. Omitting the
return annotation keeps the existing JSON result behavior. An unsupported
annotation raises `TypeError` when the read is registered. Action receipts
keep their own [approval contract](confirmation.md).

With multiple reads and at least one annotated result, the built-in
Chat Completions reviewer can see signatures such as `tables(guests) -> string[]`.
Only reads offered in that step contribute. Both SDKs omit the entire
summary above 4,096 UTF-16 code units.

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
