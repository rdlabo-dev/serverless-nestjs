# Estimate a restaurant wine order

The restaurant has 12 bottles of red wine and wants 20 for dinner service.
At $15 per bottle, the eight missing bottles would cost $120. This example
checks that chat and MCP report the same shortage. It never places an order.

From the repository root, run `npm ci` once to install and build the workspaces.
After setup, the example runs offline without API keys or a listening server.

```sh
node examples/typescript/restaurant/index.mjs
```

[The example](index.mjs) gives the agent and the MCP server the same
[tools](../support/staff-tools.mjs) and [staff policy](../support/staff.mjs).
The chat client sends the SKU `red` over an in-memory HTTP route. A scripted
model calls the real `shortage` tool and returns its result as JSON. The
server validates that output and explicitly projects an estimate with
`turn.toResponse({ serialize })`. The client validates the estimate with
`replySchema`. An MCP client with a read-only token then calls `shortage`
directly and checks the result against the chat estimate.

| Client field | Meaning | Example |
| --- | --- | --- |
| `data.missing` | Bottles needed | 8 |
| `data.budget` | Estimated purchase cost in US cents | 12000 |
| `meta.budget.limitTokens` | Model token allowance | 1000 |
| `meta.usage.totalTokens` | Model tokens used for this request | 17 |

The offline fixture supplies the staff identity and starts with zero tokens
used. A deployed route should authenticate each request, enforce a body size
limit and load the current allowance from server-side accounting.

## From a stock question to an approved order

Run the [second walkthrough](journey.mjs) offline with the same setup.

```sh
node examples/typescript/restaurant/journey.mjs
```

A manager asks about red wine and requests a suggestion if stock is below
20. During the first lookup, `run.steer()` adds white wine to the check.
The scripted model uses the inventory results (12 red, 20 white) to propose
eight red bottles. A follow-up on the same thread asks to place that order
without repeating the quantity. A second run starts with 15 red bottles and
checks that both approval and execution use the new proposal of five.

The first approval records a simulated order and formats the quantity with
`reply(result)`. Repeating it returns `Action completed.` and leaves the
order count at one. Both responses use zero model tokens. The order list
and lock are local to one process.
