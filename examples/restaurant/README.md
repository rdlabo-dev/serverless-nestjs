# Estimate a restaurant wine order

The restaurant has 12 bottles of red wine and wants 20 for dinner service.
At $15 per bottle, the eight missing bottles would cost $120. This example
checks that chat and MCP report the same shortage. It never places an order.

From the repository root, run `npm ci` once to install and build the workspaces.
After setup, the example runs offline without API keys or a listening server.

```sh
node examples/restaurant/index.mjs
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
