# Examples

Start with [a table for four](README.md#ask-about-a-table) to use your own model.
Use the examples below to check specific behavior before connecting real data.

Run `npm ci` at the repository root. The examples in this table use local data and scripted model responses.

| Start with | Run from the repository root | What to look for |
| --- | --- | --- |
| [Booking change](../../examples/typescript/approval.mjs) | `node examples/typescript/approval.mjs` | Quote over MCP, confirm in the app and retry the same decision. Check that SQLite records one change. |
| [Music library](../../examples/typescript/music.mjs) | `node examples/typescript/music.mjs` | Two listeners ask the same question. Chat and MCP each return the current listener’s last saved song. |
| [Chat only](../../examples/typescript/example.mjs) | `npm run example` | The agent calls `stock` and answers with the count. |
| [MCP only](../../examples/typescript/mcp.mjs) | `npm run example:mcp` | The official client lists and calls `stock` without a model. |
| [Chat and MCP with shared tools](../../examples/typescript/support/inventory.mjs) | `npm run example && npm run example:mcp` | Both import the same `tools` map. Change the red count once and rerun both. |
| [Chat and MCP with shared permissions](../../examples/typescript/shared.mjs) | `npm run example:shared` | A signed-in user and a scoped token use the same inventory policy. |
| [Server and device history](../../examples/typescript/history.mjs) | `node examples/typescript/history.mjs` | Compare a fresh stock lookup with a prior answer retrieved after a page retry. |
| [Restaurant order estimate](../../examples/typescript/restaurant/) | `node examples/typescript/restaurant/index.mjs` | Check an order estimate over HTTP and MCP with separate business and token budgets. |

For a server integration, try the [Workers AI handler with Hono](providers/cloudflare.md#use-the-handler-with-hono)
or the [NestJS inventory demo](../../examples/typescript/serverless-nestjs/README.md#inventory-demo).
Both guides include a local check with scripted model responses.

The [authenticated example](../../examples/typescript/shared.mjs) prints the following counts.

```text
Chat: red: 12 bottles
MCP: red: 12 bottles
```

Try a second read with `npm run example:shared -- shortage`. Both paths
return `{"sku":"red","missing":8}` for a target of 20 bottles.
To try your own lookup, add a read beside `shortage` in
[staff-tools.mjs](../../examples/typescript/support/staff-tools.mjs) and pass its name after `--`.
The offline model sends `{ sku: 'red' }` to the selected read. Both reads require
`inventory.read`. The MCP token grants only that permission.

Use `npm run playground -- --shared shortage` to try the same read interactively
with literal SKUs. For natural language, `npm run playground -- --shared --openrouter`
or `npm run playground -- --shared --vercel` sends **paid requests** with the
shared tools. Use synthetic data only. The example signs in as a demo user.
For a separate project, install the [provider dependencies](providers/README.md) first.

Run the standalone examples with `npm run example` for chat or
`npm run example:mcp` for MCP. [The chat example](../../examples/typescript/example.mjs) prints `red: 12 bottles`. Change 12 to 24
in [inventory.mjs](../../examples/typescript/support/inventory.mjs) and run it again. The answer comes
from the tool. Run `npm run playground` and enter `red` or `blue`, then `/new` to start
over or `/exit` to quit. The [offline fixture](../../examples/typescript/support/local-provider.mjs)
accepts literal SKUs, always approves and simulates token counts.

For natural language, set the corresponding server key and explicitly run
`npm run playground -- --openrouter` or `npm run playground -- --vercel`.
These modes **make paid requests**. Try “How many red bottles?” followed by
“If we use six of those, how many remain?”

## Take the booking example to production

The [example](../../examples/typescript/approval.mjs) has one guest and one
booking. It uses an in-process HTTP client and a private directory. Each approval
attempt reopens SQLite and reloads the thread in a fresh agent.

| Boundary | Replace the demo with | Verify before launch |
| --- | --- | --- |
| Identity | [Resolve the session and current grants](http.md#per-user-tool-permissions) on each request. Bind the service to the selected booking. | A different user cannot quote or resume it. A view-only token cannot list or invoke the action. |
| Confirmation | Display the target, changes and warnings in your UI. [Resume the stored command](confirmation.md) on an explicit decision. | Change the price before the click. The guest must see the new terms before saving. |
| Persistence | Use a [durable store with a cross-worker lock](confirmation.md#storage-and-failure-recovery). Save the claim before calling the service. | Restart a worker and replay the decision. Check the receipt and booking version. |
| Business write | Check current ownership and version atomically with the change and its unique receipt. | Lose the response after commit. [Reconcile the receipt](confirmation.md#reconcile-an-uncertain-write) before retrying. |

Keep MCP read-only for this workflow. To allow confirmed writes through
MCP, the [host must collect and consume its own approval](../../sdk/typescript/mcp/README.md#host-approval).
The chat decision belongs to the original thread.

## Inspect a correction

Run `npm run demo` from the checkout. The scripted model proposes blue even though the question asks for red. The reviewer asks for a correction before the inventory tool runs.

```text
How many red bottles are in stock?
routine (rejected arguments) → routine (accept) → called stock → routine (accept)
12 red bottles in stock. · 25 tokens
Rejected blue before execution. Inventory reads: red
```

The 25 simulated tokens include the rejected attempt. The demo then answers
a follow-up, blocks an unconfirmed write and stops an over-budget request.

To follow a correction in your app, [observe a run](api.md#observing-a-run).
For a complete integration, see how the [restaurant app](restaurant.md) shares
a stock lookup across chat, its own screen and MCP.
