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

Use one list for all roles, for example `tools=[tables, edit, update]`.
Plain functions are reads. When migrating an existing list of writes or
drafts, mark each function with `@tool(kind=ToolKind.ACTION)` or `@tool(kind=ToolKind.PROPOSAL)` before registering it.

Pass `tools=[tables]` to `Agent` or [serve the same lookup over MCP](mcp.md).
The docstring describes the lookup and the parameter types define its input. The return type defines the public result.
Register only functions the caller can use. Names must be unique.

## Dates in portable tools

Use the same concrete ISO date for chat and MCP. For “tomorrow”, pass the
selected venue’s business date from trusted app state on each turn.

```python
result = await thread.run(
    "How many bookings tomorrow?",
    instructions="Business date: 2026-12-19 (Saturday). Weeks start Monday.",
)
```

The expected lookup is `2026-12-20`. A `str` annotation alone does not
validate dates. Check the ISO value and business rules in the app.
For read recovery, supply the original run’s business date again, even
after midnight. For a change, show the concrete date in the preview.

## Preview a change

Share one preview function across a quote and an approval. The action
declares the inputs. A keyword-only `context` receives private services
from the host. Reserve this name for trusted data. Rename an existing
keyword-only business parameter named `context` before upgrading.

```python
from agent_inside import Agent, ToolKind, tool

def quote(guests, *, context):
    return context.booking.preview(guests)

@tool(kind=ToolKind.ACTION, enabled=lambda ctx: ctx.can_edit, preview=quote)
def update(guests: int, *, context, expected_version):
    """Change the number of guests."""
    return context.booking.commit(guests, expected_version, context.operation_id)

def build_agent(model, approve):
    return Agent(model, tools=[update], contract_version="1", approve=approve)
```

For “What would four cost?”, call `await agent.run(question, context=ctx)`.
Chat offers `preview_update` under the action’s access check. It returns
summary, changes and optional warnings. The revision stays private. A quote
creates no pending approval. Keep the preview side-effect free and unpaged.
Return the display directly. A public preview cannot use `to_model_output`
because it would change the quote without changing the approval display.

The chat read inherits the action's access check. Return only fields the
caller and model may see. For an independent estimate, define a read with
its own access check and share the pricing function with the action.
Chat limits automatic names to 64 characters and rejects collisions.

Permission to apply the change is separate. Use `@tool(kind=ToolKind.READ, enabled=...)`,
`@tool(kind=ToolKind.ACTION, enabled=...)` or `@tool(kind=ToolKind.PROPOSAL, enabled=...)` for application checks.
Pass a boolean or a synchronous or asynchronous predicate receiving the private context.
Plain functions remain available. A change to the available tools requires a new
thread. Change the thread scope when the same tools expose different records.

For “Change it to three”, supply `operation=ctx.operation_id` and
`journal=ctx.journal` as well. Only then can the versioned action be offered.
The host rechecks ownership, version and idempotency in the same transaction.
See [approval and recovery](confirmation.md) and [MCP actions](mcp.md#offer-a-change).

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

Compare [inventory lookups](examples.md#inspect-a-lookup) in the Playground.

## Select public fields

When your existing function returns private fields, project the result before
validation, paging or disclosure to chat and MCP. The projection's return
annotation describes the public result.

```python
from agent_inside import ToolKind, tool

def public_names(rows) -> list[str]:
    return [row["name"] for row in rows]

@tool(kind=ToolKind.READ, to_model_output=public_names, paginate=True)
def inventory(*, context):
    """List wines in the current shop."""
    return context.shop.inventory()
```

Calling `inventory` in your own application still returns the original rows.
With paging enabled, a small first result is unchanged. For larger results,
collect the JSON text excerpts using `nextCursor` with the same filters.
Discard older excerpts when `restarted` is true. A page alone cannot establish
a total. Each call rechecks access and reads current data. For a native
cursor, omit `paginate`. An action can use `@tool(kind=ToolKind.ACTION, to_model_output=...)`
to select a public receipt string. For a projected action, return the same raw receipt shape under
`text` from `journal.reconcile` when completed. Both paths apply the same
projection. Without one, reconciliation must return public text.

## Draft a change

```python
from agent_inside import Agent, ToolKind, tool

@tool(kind=ToolKind.PROPOSAL)
def edit(guests: int):
    """Propose a party size for the user to review."""

def draft_agent(model):
    return Agent(model, tools=[edit])
```

A reviewed proposal returns `result.proposal` with `name` and `args`.
The function describes the form and is never executed. Render the draft
in your app. A write still requires its own authorization and approval.
