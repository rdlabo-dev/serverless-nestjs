# Runtime source map

To follow a question from the app to a tool and back, start with the
[table lookup](../../../../docs/typescript/README.md#ask-about-a-table) and trace one turn below.

Start at [createAgent](agent/factory.ts). The [conversation interface](agent/conversation.ts) binds run and runStreamed to shared thread storage for both text transports. AI SDK connections use the [managed assistant](providers/ai-sdk/managed.ts). A [direct preset](agent/direct.ts) binds the same operations to the [response plan](agent/response.ts). [Request registration](request/register.ts) binds validated, host-authorized inputs to the same response runner. Only [control proposals](tools/controls.ts) depend on the available fields and buttons.

[Request scope](agent/request.ts) takes the authenticated service context, snapshots the allowed tool names and binds the token account before loading a thread. [Thread storage](conversation/thread-store.ts) partitions and serializes work by owner. [Progress delivery](conversation/events.ts) is shared by text and [structured threads](conversation/thread.ts). The billing key stays independent of permission changes.

## Follow one turn

1. [Routing](routing/) asks [Jev](routing/jev.ts) about difficulty and [selects a model](routing/route-model.ts).
2. [Context](context/) restores [older summaries](context/compaction.ts) separately from [recent turns](context/history.ts) and [fits each request](context/live-history.ts).
3. [The host](loop/turn.ts) executes commands from the Rust turn driver. [Generation](loop/generation.ts), [review](loop/decisions.ts) and [drafts](loop/draft.ts) share one [Wasm instance](loop/runtime.ts) per turn.
4. [Usage](usage/) records [observed work](usage/accounting.ts) and [settles reservations](usage/budget.ts). [Conversation storage](conversation/) keeps state across turns. [Transport](transport/) handles HTTP and public errors.

## Where to make a change

- For a business rule, change the application's tool or policy. For a shared tool contract, start at [the tool registry](tools/registry.ts) or [terminal handlers](tools/terminal.ts).
- For tool selection within a turn, see [managed tools](providers/ai-sdk/managed-tools.ts) and [structured tools](agent/structured-tools.ts). [Request plans](request/plan.ts) determine which tools are available for a request.
- For provider formats, see [AI SDK](providers/ai-sdk/), [Cloudflare](providers/cloudflare/), [OpenRouter](providers/openrouter/), [Vercel AI Gateway](providers/vercel/) and [Responses](providers/responses.ts).
- For public imports, check [package exports](../package.json) and the [entry point tests](../test/entrypoints.test.mjs). Keep behavior specs beside the implementation.
