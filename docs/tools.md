# Define tools that share a scope

[Developer guide](../GUIDE.md)

For a normal conversation use `tools: { stock }` and the server's `context` as in the [HTTP example](http.md#pass-private-context-to-an-ai-sdk-tool). A screen can use portable reads or existing SDK tools when it needs a custom request schema, a typed reply or per-request authorization. The server supplies a trusted shop after authentication.

```ts
import { createScreenAgent, tool, ToolKind, type ToolContext } from '@agent-inside/core';
import { workersProvider, type WorkersProviderBinding } from '@agent-inside/core/cloudflare';
import { z } from 'zod';

type Shop = { name: string; count(item: string): Promise<number> };
const stock = tool({
  kind: ToolKind.Read,
  permissions: ['inventory.read'],
  description: 'Count an item at the selected shop.',
  inputSchema: z.strictObject({ item: z.string().trim().min(1) }),
  async execute({ item }, { context }: ToolContext<Shop>) {
    return String(await context.count(item));
  },
});

export function inventory(ai: WorkersProviderBinding, gateway: string, shop: Shop, permissions: readonly string[]) {
  return createScreenAgent({
    provider: workersProvider(ai, gateway),
    schema: z.object({ message: z.string().trim().min(1) }),
    tools: { stock },
    prepare: ({ message }) => ({ message, context: shop, permissions }),
    reply: (message) => ({ message, fields: [], action: null }),
    guard: {
      fields: { shop: z.string().nullable() },
      check: ({ shop: requested }, current: Shop) => {
        if (requested !== null && requested !== current.name) return 'Select that shop first.';
      },
    },
  });
}
```

Return current server permissions from `prepare` for protected portable reads.
Every declared permission is required before routing. Omitting permissions selects
only unmarked portable reads. SDK tools still use their own `policies.enabled`.
Portable actions and proposals cannot run on this read-only path.

Register another tool in `tools` to inherit the same check. The optional `guard` extends each tool's Zod 4 object with shared fields, validates all inputs, checks the scope, then removes the shared fields before execution. A returned message or reply stops the call. The server must still authorize every operation. In the restaurant app, `policies` explicitly exempts the few tools that accept no branch name with `scoped: false`.

Only register read-only server tools with validated inputs here. Provider tools and SDK approval flows are rejected. Strings pass through `reply`, structured replies and `fromEvidence` results pass through unchanged, and an absent result requests a retry. For SDK-free structured operations see the [lower-level request plans](screen.md#lower-level-request-plans).

## Portable tools

Use `@agent-inside/core/tools` for shared business operations. It loads Zod
without the AI SDK, providers or agent loop. Use `tool` for a named map.
`defineTool` takes a name inside the declaration for lower-level lists.
Both use the same schema and confirmation checks.

```ts
import { bindTools, tool, ToolKind, type ToolContext } from '@agent-inside/core/tools';
import { z } from 'zod';

type Services = { inventory: { count(sku: string): Promise<number> } };
const inventory = tool({
  kind: ToolKind.Read,
  description: 'Look up current stock by SKU.',
  inputSchema: z.strictObject({ sku: z.string() }),
  execute: ({ sku }, { context }: ToolContext<Services>) => context.inventory.count(sku),
});

export const tools = { inventory };
export const operations = bindTools(tools);
```

To use [Agent Inside Auth](../packages/auth/README.md), declare business
permissions on every portable tool, for example `permissions: ['inventory.read',
'prices.read']`. Both permissions are required. Multiple tools can share them.
Raw `bindTools` adapters should filter using `operation.permits(permissions)`
and pass the same `permissions` with `context` to `operation.execute`.
The operation checks again before validation, approval or execution.

Pass `tools` directly to `createAgent({ provider, tools })` or `createMcpServer({ name, version, tools })`.
A shared map must avoid the agent's reserved names `other`, `ask_user`, `answer_question`
and `explain_blocker`. MCP-only maps do not reserve these names.

Use `ToolContext<Services>` to declare each handler's dependencies. For a map with
inventory and pricing handlers, TypeScript requires both services on the execution
context and limits `allowedTools` to keys of that map. Both paths describe the
input before Zod transforms and validate it once per invocation. Strict model
schemas can require explicit values where MCP clients may rely on defaults.

Adapter authors
can instead use `operations` to access each operation's name, `kind`, description,
JSON Schema in `parameters`, and `execute(args, { context, abortSignal })`.
Invalid arguments return `undefined` without invoking the handler. Pass an optional
`onInvalidArguments(fields)` in the execution options to distinguish this case from
a handler returning `undefined`. The callback receives only declared top-level field
names and can receive an empty array for an object-level error. Actions
enforce approval and the [same output policy](conversations.md#actions-and-existing-tools).
Adapters must authenticate callers and select authorized tools themselves.
For Streamable HTTP, pass the same map to [createMcpServer](../packages/mcp/README.md).
The MCP adapter leaves model execution and accounting to the external client.

For existing AI SDK tools and screen helpers use `@agent-inside/core/ai-sdk`.
An unmarked SDK tool retains its own output semantics. Declare writes with
`ToolKind.Action` to use Core's confirmation and disclosure rules.
