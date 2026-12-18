# How the restaurant app connects an assistant

A manager checks wine stock in chat, on a screen or through an MCP client.
Each path should return the same count for the same restaurant. Share the
lookup and let the [screen](screen.md) decide how to display it.

## Try the integration locally

Run `npm ci` and `npm run example:shared` in this repository.
The [chat and MCP example](../../examples/typescript/shared.mjs) uses one [permissioned inventory tool](../../examples/typescript/support/staff-tools.mjs)
for both entry points. Both clients return the count for the same SKU.

For a custom screen, [inventoryScreen](../../examples/typescript/screen.mjs) uses the same lookup.
`draftReply` supplies drafting instructions without changing the data returned to MCP.
Use a structured provider such as [Workers AI](providers/cloudflare.md).
The offline chat fixture uses AI SDK models and cannot run this screen handler.

```js
import { workersProvider } from '@agent-inside/core/cloudflare';
import { inventoryScreen } from './examples/typescript/screen.mjs';
import { Permission } from './examples/typescript/support/staff-tools.mjs';

// Called after authentication. Bind inventory to the authorized tenant.
export function handleScreen(request, env, session) {
  const provider = workersProvider(env.AI, env.GATEWAY_ID);
  const screen = inventoryScreen(provider, () => ({
    context: { inventory: session.inventory },
    permissions: session.canReadStock ? [Permission.Read] : [],
  }));
  return screen.handle(request);
}
```

Send a JSON POST with `{"message":"How many red bottles?"}`. The optional transcript
example keeps display text and model context separate. Run `node --test test/shared.test.mjs`
to exercise the HTTP handler with a scripted Workers binding, check access filtering
and verify history projection offline.

## A restaurant workflow

A restaurant manager asks how many bottles were ordered, then corrects
the date. A valid date can still refer to the wrong day. Counting orders
also depends on which venue the manager can access and which records
count as orders.

1. **Authorize the request.** The restaurant app
   connects Workers AI, checks rate limits and binds the organization budget.
   The restaurant app verifies venue membership and decides which records can be read.
2. **Select and check a tool.** Agent Inside asks Jev about difficulty
   and candidate reads, routes the request and reviews the proposed call
   against the conversation. If review flags yesterday's date, the loop can
   request a correction before querying orders.
3. **Count from approved records.** The order tool
   applies the restaurant app's rules for quantities and prior order results.
   A previous answer alone cannot establish today's count.
4. **Deliver and account.** Core manages the model context, checks drafted
   answers, records usage and handles JSON or streaming delivery. The restaurant app
   owns encrypted transcript storage, the billing period and final UI.

The restaurant app uses [custom requests](screen.md#custom-requests)
because a selected booking and an action card carry application-specific
meaning. For a chat that needs only text and conversation history, start
with the [inventory server](../../examples/typescript/server.mjs).

This example describes the code paths. The [Playground walkthrough](examples.md#inspect-a-correction)
shows a scripted correction and cannot predict live review accuracy.
