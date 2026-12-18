# Define tools that share a scope

## Look up tables

Use the guest’s authorized venue for this request. The model supplies
the party size. Your app decides which restaurant to query.
Define the arguments with `inputSchema` and the public result with
`outputSchema`. Here the caller supplies a positive guest count and
receives a list of times.

```ts
import { ToolKind, tool } from '@agent-inside/core';
import { z } from 'zod';

const tables = tool({
  kind: ToolKind.Read,
  description: 'Find tables tonight',
  inputSchema: z.object({ guests: z.int().min(1) }),
  outputSchema: z.array(z.string()),
  execute: ({ guests }) => venue.findTables(guests),
});
```

Pass `tools: { tables }` to `createAgent` or [serve the same lookup over MCP](mcp.md).
For a shared server, resolve the venue from the authenticated caller on every
request. Return only the times the caller may see.

If the function takes no arguments, omit `inputSchema`. Core supplies an
empty object schema and rejects extra arguments before calling the function.
This lookup needs no schema library.

```ts
import { ToolKind, tool } from '@agent-inside/core';

const listGroups = tool({
  kind: ToolKind.Read,
  description: 'List accessible groups.',
  execute: () => getGroups(),
});
```

## Offer a tool only when it is available

Build the tools once. Load the current membership and venue once per request
and pass them in the host context. Both chat and MCP infer that context from
the same map.

```ts
import { ToolKind, tool, type Tools } from '@agent-inside/core';
import { z } from 'zod';

type Context = { canViewTables: boolean; venue: Venue };

const tools = {
  tables: tool({
    kind: ToolKind.Read,
    description: 'Find tables tonight',
    inputSchema: z.object({ guests: z.int().min(1) }),
    outputSchema: z.array(z.string()),
    enabled: ({ canViewTables }) => canViewTables,
    execute: ({ guests }, { context }) => context.venue.findTables(guests),
  }),
} satisfies Tools<Context>;
```

Use your application's `Venue` type. Pass `tools` to both constructors.
For manual access use `agent.run(message, { context })` and
`mcp.handle(request, { context, allowedTools: ['tables'] })`. With authentication,
supply context through the existing access policy.

Omit `enabled` for the usual behavior or use `false` to disable a tool.
A synchronous predicate can run more than once. Keep it free of I/O and
side effects. Disabled tools are hidden from the model and MCP list, and
direct calls are blocked. Keep authorization and target checks in your service.
Availability can only narrow access.

With [manual authorization](http.md#per-user-tool-permissions), changing
`enabled` alone leaves earlier tool results in the conversation. When access
changes, update `allowedTools`, hide the old transcript and start a new thread.
If the same tools expose different records, change the permission version in
`scope` too. Authenticated agents partition history by the effective tool list.

For a [custom screen](screen.md), pass
the same host context to `prepare`. For a reply plan, supply the same
`context` on each call to `run` or `handle`. Scope the history to the same
authorized user. Availability is checked before classification and generation.

## Ask what would change

A guest asks “What would four cost?” The booking service quotes ¥19,500
for four, up ¥8,000 from ¥11,500 for two. On the server, supply your existing
`BookingService` as `context.booking` for the guest’s selected reservation.
Its `quote` method reads the current booking and calculates the new total
without saving anything.

```ts
import { ToolKind, tool, createToolCatalog, type ToolContext } from '@agent-inside/core';
import { z } from 'zod';

type BookingContext = ToolContext<{ booking: BookingService }>;

const updateBooking = tool({
  kind: ToolKind.Action,
  description: 'Change the party size of the selected booking',
  inputSchema: z.strictObject({ guests: z.int().min(1) }),
  outputSchema: z.object({ guests: z.int(), totalJPY: z.int() }),
  approval: 'required',
  async preview({ guests }, { context }: BookingContext) {
    const { revision, date, current, totalJPY } = await context.booking.quote(guests);
    return {
      revision, summary: `Change the booking for ${date}?`,
      changes: {
        guests: { before: current.guests, after: guests },
        totalJPY: { before: current.totalJPY, after: totalJPY },
      },
    };
  },
  execute({ guests }, { context, expectedVersion, idempotencyKey }) {
    if (!expectedVersion || !idempotencyKey) throw new Error('Missing approval data');
    return context.booking.change(guests, { expectedVersion, idempotencyKey });
  },
  toModelOutput: receipt => ({ guests: receipt.guests, totalJPY: receipt.totalJPY }),
});

const bookingTools = createToolCatalog({
  update: {
    tool: updateBooking,
    permissions: ['booking.change'],
    preview: { permissions: ['booking.view'] },
  },
});
```

Pass `bookingTools` as `tools` with your [authentication policy](../../sdk/typescript/auth/README.md#in-app-conversations).
For “Change it to three,” [pause for confirmation](confirmation.md)
and show the returned changes. Bind the revision to the booking and quoted
price. On approval, `booking.change` must recheck access, verify that revision
and apply the change once per idempotency key in the same transaction.
The service returns the confirmed guest count and total in yen. Only those
two fields of the receipt are projected for output validation.

For a reusable entry, use `satisfies ToolRegistration` from
`@agent-inside/core` to check both grants while preserving the inferred
preview name. Inline entries need no annotations.

The callback on the action computes the effects. The catalog's `preview`
policy publishes a read named `preview_update`.
Omit the policy to keep an approval display private. Name collisions
fail registration. In a scoped catalog, give the read its own scopes
and check the target in the shared `authorize` callback for both names.
See [project access](../../examples/typescript/access.mjs).

With both operations available, the framework explains that an explicit
change can go straight to the action and that a prior preview is unnecessary.
It mentions required confirmation when known. With just the read, there
is no invitation to call a hidden action. No prompt configuration is needed.
These descriptions guide selection. They cannot establish the user's intent.
Withhold immediate writes until the host has established an execution request.
Keep consequential changes behind approval.

For a custom name, a standalone forecast, or a read passed to
`catalog.read`, derive `quote: previewOf(updateBooking)` before registering
permissions. Import `previewOf` from `@agent-inside/core/tools`.
Explicit aliases have independent descriptions.

The read runs the same input validation, approval policy and preview. It
returns only summary, changes and warnings. It never consumes an approval
or calls execute, including when approval is optional. Treat those display
fields as public to each recipient. Omit the read wherever that is unsafe.
Supply read-only services to the policy and preview. A callback is application
code and the library cannot prevent it from sending mail or charging a card.

Use `summary` for the target. Put facts that affect a decision into
`changes`. Each entry has a `before`, an `after`, or both. A nested value
keeps a deadline together with its time zone and fee. Use `warnings` for
uncertainty, such as delivery that cannot be guaranteed. Omit unknown
values instead of treating them as zero. Include any side effects the guest
should know about before confirming.

```js
const additionalChanges = {
  notification: { after: { channel: 'email', recipients: 3 } },
  cancellation: { after: { through: '2026-12-23T23:59:59+09:00', feeJPY: 0 } },
}
```

Compare spending limits with the quoted total of ¥19,500 in the host,
even if the model reports a different number.

## Built-in reads

Core resolves relative dates in `z.iso.date()` fields automatically using the
configured calendar. No date tool is required. Trading days and closures depend
on the app's business rules.

For data that depends on the current request, opt in explicitly.

```ts
import { currentSelection, previousRead } from '@agent-inside/core/tools';

type Context = { shop: string | null; counts: ReadonlyMap<number, { total: number }> };
const tools = {
  selectedShop: currentSelection((ctx: Context) => ctx.shop),
  explainCount: previousRead({
    description: 'Explain a count from a past reply.',
    history: (ctx: Context) => ctx.counts,
    project: row => row ? String(row.total) : 'Count unavailable.',
  }),
};
```

Supply only observations authorized for this request. An unknown `readTurn` index or explicit null passes `undefined` to
`project`. Omitting the field fails validation. No other turn is substituted.
These are unpermissioned reads. Keep private history in chat and use
`createToolCatalog` for tools that require declared permissions.

## Portable tools

Define shared operations with `tool` from `@agent-inside/core`. Import
`bindTools` from `@agent-inside/core/tools` only when an adapter needs to
invoke them directly. This helper entry point loads Zod.
Use the same tools map with `createAgent`. The map key supplies the name.
Both use the same schema and confirmation checks.

```ts
import { tool, ToolKind, type ToolContext } from '@agent-inside/core';
import { bindTools } from '@agent-inside/core/tools';
import { z } from 'zod';

type Services = { inventory: { count(sku: string): Promise<number> } };
const inventory = tool({
  kind: ToolKind.Read,
  description: 'Look up current stock by SKU.',
  inputSchema: z.strictObject({ sku: z.string() }),
  outputSchema: z.number().int(),
  execute: ({ sku }, { context }: ToolContext<Services>) => context.inventory.count(sku),
});

export const tools = { inventory };
export const operations = bindTools(tools);
```

For [Agent Inside Auth](../../sdk/typescript/auth/README.md), register every protected
tool with `createToolCatalog` as in the screen example below.
All listed permissions are required. Multiple tools can share them.
Plain `tool()` rejects permission declarations.
Raw `bindTools` adapters should filter using `operation.permits(permissions)`
and pass the same `permissions` with `context` to `operation.execute`.
The operation checks again before validation, approval or execution.

Pass `tools` directly to `createAgent({ model, tools })` or `createMcpServer({ name, version, tools })`.
A shared map must avoid the agent's reserved names `other`, `ask_user`, `answer_question`
and `explain_blocker`. MCP-only maps do not reserve these names.

Use `ToolContext<Services>` to declare each handler's dependencies. For a map with
inventory and pricing handlers, TypeScript requires both services on the execution
context and limits `allowedTools` to keys of that map. Both paths describe the
input before Zod transforms and validate it once per invocation. Strict model
schemas can require explicit values where MCP clients may rely on defaults.

For model calls, a plain `z.object()` rejects undeclared fields
before Zod can strip them, including fields on nested objects and array
items. Use `z.discriminatedUnion()` with a literal or enum tag for overlapping
object variants. In a regular `z.union()`, a validator can coerce or replace
even a literal value. A call is rejected if a candidate branch could discard
a supplied field. For untagged unions, the parsed result must also retain
the supplied fields. For example, a fallback cannot turn
`[{ booking: "K8" }]` into `["current"]`. Move intentional field renames
inside the handler when using these unions. If a batch is rejected before
validation, the agent asks for clarification when an untagged union contains
record fields whose preservation it cannot verify. Use
`z.looseObject()` or `.catchall()` for intentionally open objects.

If an action or proposal includes an undeclared field, the agent can ask
for clarification. It cannot retry the operation by dropping that field
until the user provides new input. A lookup or an incorrect value for a
declared field can still be corrected within the turn.

Adapter authors
can instead use `operations` to access each operation's name, `kind`, description,
JSON Schema in `parameters`, and `execute(args, { context, abortSignal })`.
Invalid arguments return `undefined` without invoking the handler. Pass an optional
`onInvalidArguments(fields)` in the execution options to distinguish this case from
a handler returning `undefined`. The callback receives only declared top-level field
names and can receive an empty array for an object-level error. Actions
enforce approval and the [same output policy](conversations.md#actions-and-existing-tools).
Adapters must authenticate callers and select authorized tools themselves.
For Streamable HTTP, pass the same map to [createMcpServer](../../sdk/typescript/mcp/README.md).
The MCP adapter leaves model execution and accounting to the external client.

Use `tool` from `@agent-inside/core` to define every local operation. The
AI SDK adapter handles model calls and schema conversion. Core validates
the proposed arguments and keeps execution in the host. Choose an
[action](conversations.md#actions-and-existing-tools) for writes.

Provider-hosted tools such as web search can
run remotely. Only send the provider capabilities the caller may use.
Registration rejects provider tools with an SDK approval requirement
because the app cannot enforce that check before remote execution.

The root `tool` accepts Standard Schema validators that also expose a JSON
input schema. It works without Zod or the AI SDK. The `pageCursor` export
from `@agent-inside/core/tools` remains a Zod schema for use in Zod objects.

## Dates in portable tools

Set `timeZone: 'Asia/Tokyo'` on the agent or MCP server. Keep using
`z.iso.date()` in the tool. The caller can send an ISO date, `today`,
`yesterday`, `tomorrow`, `month_start`, `month_end`, a day such as
`{ dayOfMonth: 31, direction: 'next' }` or a period boundary such as
`{ period: 'last_week', edge: 'from' }`. Both directions include today and
skip months without that day. Handlers and approval checks receive ISO dates.
Use `z.iso.date().meta({ relative: false })` for literal dates such as a
birthday. The original Zod schema outside the tool is unchanged.
Relative dates work in object properties, including nested objects, arrays,
optional and nullable fields, and unions. For tuples, records and recursive
schemas, provide literal ISO dates.

The default is UTC and weeks start Monday. For a different trading day, pass
`calendar: { today, timeZone, weekStartsOn: 0 }` from trusted application
state at invocation. A saved confirmation retains its original date.
Opening days and holidays belong to the business. Bump the execution version
when changing the date contract of durable operations.

### Ground user-supplied values

Describe each field and when to leave it empty in the tool schema. For example,
distinguish actual stock from a target or a proposed change. The operation
review checks the proposed values against the conversation before execution.
For sensitive inputs ask for the source excerpt too. Validate that it occurs
in the request and verify the record, unit and business constraints in the tool.

## Share a catalog across requests

If `inventory.read` grants the same access to every authorized stock lookup,
use a permission map as in the [authentication example](../../sdk/typescript/auth/README.md#share-one-policy-across-chat-and-mcp).
For access that depends on the target record, supply a second argument to
`createToolCatalog`. This form binds the tools to the authenticated owner.
Keep user data and services in the request context. The owner-scoped form
accepts reads and actions. Register each read once to keep its direct
invocation bound to one permission policy.

```ts
import { ToolKind, createToolCatalog, tool, type ToolContext } from '@agent-inside/core';
import { z } from 'zod';

type Services = {
  permissions: readonly string[];
  canRead(sku: string): Promise<boolean>;
  count(sku: string): Promise<number>;
};
const stock = tool({
  kind: ToolKind.Read,
  description: 'Count stock by SKU',
  inputSchema: z.strictObject({ sku: z.string() }),
  outputSchema: z.number().int(),
  execute: ({ sku }, { context }: ToolContext<Services>) => context.count(sku),
});
const entries = { stock: { tool: stock, permissions: ['inventory.read'] } } as const;
const catalog = createToolCatalog<typeof entries, Services>(entries, {
  visible: (rule, services) => rule.permissions.every(name => services.permissions.includes(name)),
  async authorize(rule, input, services) {
    if (typeof input.sku !== 'string' || !(await services.canRead(input.sku))) {
      throw new Error('Access denied');
    }
  },
});
```

Use `createMcpServer({ name, version, catalog })` for a workspace. For in-app
chat, create the agent once with `tools: catalog.tools`. Bind the conversation
to a server-derived owner and a unique membership generation on every request.

```ts
await agent.run(message, {
  ...catalog.access(services, approve),
  scope: [tenantId, userId, membershipId],
  threadId,
});
```

Catalog agents require a scope, including on `startThread` and `resumeThread`.
Start a new thread after a membership change. Old unscoped catalog histories
are inaccessible. Do not copy them into a new scope without proof of ownership.

Omitting the per-request approval callback makes the catalog read-only.
A catalog permission is an application policy label. The host authenticates the
caller and decides which business records they can access.

If your chat already selects a read, pass its registered definition to
`await catalog.read(stock, { sku: 'red' }, services)`. This checks the schema,
visibility and live permissions in the same scope as MCP. Use the original
definition object. Copies, unregistered reads and actions are rejected.
Project only the fields the answer needs before passing the result to a model.

For a shared business calendar, set `calendar: services => ({ timeZone: services.timeZone })`
on the catalog. Both `catalog.read` and `catalog.access` use it, including the
MCP catalog adapter. Set `today` only when the business date is explicitly known.

For a user who can edit just one of several shops, use these checks.

1. `visible(rule, services)` checks whether any shop allows the operation.
2. `authorize(rule, input, services)` checks the specific shop and throws on
   denial. Return nothing on success. Any returned value, including a boolean,
   fails the check. The optional `scope(services, work)` can route those reads to the
   primary database.
3. For an action, check the target in `authorize`. Use `approval: 'not_required'`
   when the host manages the entire confirmation flow. A tool requiring its own
   confirmation cannot be unlocked by the catalog callback.
   The host must supply an approval callback through
   `catalog.access(services, approve)`. Only return a key after verifying a
   trusted approval for this operation and its validated arguments.
   A configured preview review must allow the operation before the catalog
   consumes that receipt. An owner-bound catalog rejects actions wrapped in
   `approvedAction` because the catalog already consumes the receipt.
4. After approval, the runtime checks access again before dispatch. Use
   `execute(input, { context, idempotencyKey })` to apply the approved change.
5. During recovery the catalog rechecks visibility and grants inside
   `scope`. The original input may no longer be available. The host's
   `reconcile` must look up the key in the authenticated tenant and check
   the current user's access to that receipt. The original target check in
   `authorize` does not grant access to a receipt.

Enforce ownership, revisions and idempotency in the business transaction.
Select public fields for standalone and MCP calls with `toModelOutput`.

### Use an existing AI SDK model and message table

Use `aiSdkDecisions(model)` from `@agent-inside/core/ai-sdk` when the provider supports structured output. Classification and review call this model and contribute to the turn usage.

For an app that already owns its chat transcript, load authorized rows in chronological order. Create one adapter per request. Each row has a unique string ID, a user or assistant role, and text content.

```ts
const history = messageHistory(rows, previousCheckpoint) // @agent-inside/core
const agent = createAgent({ model, tools, storage: { conversations: history.conversations } })
const turn = await agent.run(message, { threadId: history.threadId, scope: [session.tenantId, session.userId] })
if (turn.finishReason === 'completed') {
  await appendPair(message, turn.text, history.checkpoint())
}
```

The temporary thread ID belongs to this request. Save the new message pair and any new checkpoint atomically against the version you read. Keep the previous checkpoint when no replacement is returned. The checkpoint references an assistant row ID. Load complete pairs including that row. Use a durable ThreadStore for interrupts or recovery.

### Reading a long document

Use `textPage(source, offset)` from `@agent-inside/core/context` in a read tool.
Accept an optional integer offset starting at zero. Tell the model to pass the
returned `nextOffset` unchanged for the next page, keeping the same document
version and filters. A null cursor marks the end. Recheck access on every read.
The default 8 KiB budget includes JSON escaping and the cursor. Use the third
argument to leave room for other evidence. A page is an excerpt and cannot
establish totals for the entire source.

When routing selects a read on the AI SDK path, a nonempty `nextCursor` or a
positive integer `nextOffset` keeps that read available for another call.
The model can answer from the current page. Each additional call still
requires review and counts toward the turn limits.

For changing lists, use `pageToolResult(await search(filters), cursor)` from
`@agent-inside/core/tools`. Authorize and fetch on **every call**. Small JSON
results pass through. Larger ones return a JSON excerpt in `text` and an opaque
`nextCursor`. Tell the model to keep the filters fixed, discard earlier excerpts
when `restarted` is true, and stop at a null cursor. Use deterministic ordering.
The cursor detects content changes and grants no access.

Use the input name `cursor` for automatic restart handling. Within a turn,
a restart replaces earlier pages of the same tool and filters in model input
and saved conversation evidence. The execution journal still records each read.
The default managed loop can read three 8 KiB pages and answer in four steps.
A read-only AI SDK catalog with multiple reads and at least one public output schema gets five steps
by default, enough for four reads and an answer. Explicit limits still apply.
For larger comparisons, return a compact projection or aggregate from the tool.
A missing page cannot support a complete total.

For a read returning a large JSON value, set `paginate: true` on
its definition. Chat and MCP tools then accept an optional `cursor` and
return the same pages. Trusted `catalog.read` calls still validate and
authorize the original input and return the complete result. Leave this
option off for native cursors. For a custom read, use `pageCursor` from
`@agent-inside/core/tools` as the schema for the `cursor` field.
Automatic paging accepts closed or stripping object schemas with field-level
checks. For whole-object refinements, open objects or custom cursors, use
`pageToolResult` explicitly so transport fields cannot satisfy a business rule.

Adding fields through `guardReads` requires a closed object with field-level
validation. For whole-object rules, declare all fields explicitly, refine only
the business fields, and authorize the target against context inside `execute`.
A guard with empty fields sees only an empty object and the context.

### Action identity and notifications

Keep approved action inputs plain JSON after schema transforms. Use arrays for
collections and ISO strings for dates. Object key order can vary between
approval and dispatch. Array order is significant. A receipt is single-use.
The optional `onActionStart` on a bound operation is a best-effort notification.
Exceptions and rejected promises from it do not stop a write. Put all admission
decisions in the authorization and approval callbacks.

## Validate the public result

Set `outputSchema` on a portable read to validate or transform its result
before paging, history or delivery to chat and MCP. The schema can be any
Standard Schema validator, including asynchronous ones. A failed validation
withholds the result. A trusted `catalog.read` gets the validated, unpaged value.

```ts
const stock = tool({
  kind: ToolKind.Read,
  description: 'Check warehouse stock',
  inputSchema: z.object({ sku: z.string() }),
  execute: ({ sku }) => inventory.find(sku),
  outputSchema: z.object({ quantity: z.number().int() }),
});
```

For actions, `outputSchema` validates only the fields explicitly selected by
`toModelOutput`. If projection or validation fails after the write, standalone
and MCP calls receive only `{ status: 'completed' }`. For chat, use an
[Action reply](conversations.md#actions-and-existing-tools).
Proposals cannot have an output schema.

## Restrict a screen to the current shop

A server can check stock while a manager can also reserve bottles.
Keep one catalog for chat and MCP and grant each person only the operations
they can use. [Migrating existing tools?](tool-migration.md)

Define the operation once with Core. For a protected catalog, register
`{ tool: operation, permissions: ['inventory.read'] }` under its public
name. All listed permissions must be current. A lookup can run without
approval. A write must declare [its approval policy](confirmation.md).

Give a tool an optional `title` for people. Use `event.title ?? event.name` on
`tool.started` and `tool.completed`. Show `interrupt.title` when present above
the approval summary, changes and warnings. Keep using the map key for
calls and permissions. MCP clients receive the same title in `tools/list`.

For a normal conversation with the protected `stock` tool below, pass `auth` to
`createAgent` and a trusted `principal` to `run`. See [in-app conversations](../../sdk/typescript/auth/README.md#in-app-conversations). A screen can use portable reads when it needs a custom request schema, a typed reply or per-request authorization. The server supplies a trusted shop after authentication.

```ts
import { createAgent } from '@agent-inside/core';
import { createToolCatalog, draftReply, definePermissions, tool, ToolKind, type ToolContext } from '@agent-inside/core';
import { workersProvider, type WorkersProviderBinding } from '@agent-inside/core/cloudflare';
import { z } from 'zod';

const Permission = { InventoryRead: 'inventory.read' } as const;
const { isPermission } = definePermissions(Permission);
type Shop = { name: string; count(item: string): Promise<number> };
const countStock = tool({
  kind: ToolKind.Read,
  title: 'Check stock',
  description: 'Count an item at the selected shop.',
  inputSchema: z.strictObject({ item: z.string().trim().min(1) }),
  outputSchema: z.object({ stock: z.number().int() }),
  async execute({ item }, { context }: ToolContext<Shop>) {
    return { stock: await context.count(item) };
  },
});

const { stock } = createToolCatalog({
  stock: { tool: countStock, permissions: [Permission.InventoryRead] },
});

// Resolve access from the trusted request context on every turn.
type CurrentAccess = () => Promise<{ shop: Shop; permissions: readonly string[] } | null>;

export function inventory(ai: WorkersProviderBinding, gateway: string, currentAccess: CurrentAccess) {
  return createAgent({
    model: workersProvider(ai, gateway),
    tools: { stock: draftReply(stock, { instructions: 'Explain the current stock.' }) },
    request: {
      schema: z.object({ message: z.string().trim().min(1) }),
      async prepare({ message }) {
        const access = await currentAccess();
        if (!access) return new Response('Forbidden', { status: 403 });
        return { message, context: access.shop, permissions: access.permissions.filter(isPermission) };
      },
      reply: (message, details) => ({ message, fields: [], action: null, ...details }),
      guard: {
        fields: { shop: z.string().nullable() },
        check: ({ shop: requested }, current: Shop) => {
          if (requested !== null && requested !== current.name) return 'Select that shop first.';
        },
      },
    },
  });
}
```

The shared `stock` tool returns only public facts such as `{ stock: 12 }`.
Register it directly with MCP or an agent. On a screen, `draftReply` passes those
facts to a reviewed draft and formats the accepted text with `reply`. Set
`includeQuestion: false` to omit the latest question from the draft input.
The screen guard runs before the read. A guard refusal skips drafting.
Use `fromEvidence` directly only in screen-specific or structured handlers.
Evidence cannot be serialized as a tool result.

Return current server permissions from `prepare` for protected portable reads.
Every declared permission is required before routing. Omitting permissions selects
only unmarked portable reads. An empty list hides all portable reads.
Portable actions and proposals cannot run on this read-only path.

Register another tool in `tools` to inherit the same check. The optional `guard` extends each tool's Zod 4 object with shared fields, validates all inputs, checks the scope, then removes the shared fields before execution. A returned message or reply stops the call. The server must still authorize every operation. In the restaurant app, `policies` explicitly exempts the few tools that accept no branch name with `scoped: false`.

Only register read-only server tools with validated inputs here. Provider tools and SDK approval flows are rejected. Strings pass through `reply`, structured replies and `fromEvidence` results pass through unchanged, and an absent result requests a retry. For HTTP delivery see [custom requests](screen.md#custom-requests).

### Reviewing related reads

A group list can return a `groupId` that a store lookup accepts. Describe
what the tools do and declare their inputs and public outputs. For example,
the reviewer can see these signatures for the reads offered in a step.

```text
listGroups() -> { groupId, name }[]
listStores(groupId) -> { storeId, name }[]
getStock(storeId) -> number
listTags() -> string[]
```

Direct and AI SDK agents derive this context when multiple reads are
available and at least one declares a public output schema. The summary
shows field names, primitive types and arrays. It omits record values. A read-only catalog
meeting these conditions leaves the first choice to generation, so the
model can start with a prerequisite. Mixed catalogs keep their usual
classification.

The reviewer receives the summary only when it fits within 4,096 UTF-16
code units, counting each JSON-encoded signature plus one separator.
Omitting a large summary changes neither the first choice nor the step
limit.

Matching field names confer no permissions. Validate the requested record
in the application. If no authorized source can establish a fact, the
agent can explain that limitation. Repeated lookup rejections of the same
read and arguments lead to a reviewed explanation. A required lookup with
one generation left reserves that step for the explanation.
