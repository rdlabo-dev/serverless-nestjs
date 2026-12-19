# Runtime source map

To follow a question from the app to a tool and back, start with the
[table lookup](../../../../docs/typescript/README.md#ask-about-a-table) and trace one turn below.

Start at [createAgent](agent/create.ts). The [conversation interface](agent/conversation.ts) binds run and runStreamed to shared thread storage for both text transports. AI SDK connections share the [adapter contract](types/runtime.ts) with the Agent and use the [managed assistant](providers/ai-sdk/managed.ts) to run [one model turn](providers/ai-sdk/model-session.ts). The thread owns serialization and history. A [direct preset](agent/direct.ts) binds the same operations to the [response plan](agent/response.ts).

[Authorization](agent/authorization.ts) loads trusted context and [selects enabled tools](tools/access.ts) before reading a thread. [Tool registration](tools/registry.ts) binds the [shared preview names and descriptions](../../../../runtime/src/chat_previews.rs) to chat actions. [Thread storage](conversation/thread-store.ts) partitions and serializes work by owner. [Thread state](conversation/thread-state.ts) defines persisted checkpoints and receipts. [Stream delivery](conversation/stream.ts) publishes events from the same run for both transports. The billing key stays independent of permission changes. [Execution services](agent/interrupt.ts) index resumable actions once per thread configuration. Each authorized turn carries its own approval budget.

## Follow one turn

1. [Routing](routing/questions.ts) skips automatic classification when there is only one model and no lookup choice. Otherwise [Jev](routing/jev.ts) informs [model selection](routing/route-model.ts).
2. [Context](context/) restores [older summaries](context/compaction.ts) separately from [recent turns](context/history.ts) and [fits each request](context/live-history.ts).
3. [The host](loop/turn.ts) executes commands from the Rust turn driver. [Generation](loop/generation.ts) and [review](loop/decisions.ts) share one [Wasm instance](wasm.ts) per turn. The [output contract](loop/output.ts) validates structured replies.
4. [Usage](usage/) records [observed work](usage/accounting.ts) and [settles reservations](usage/budget.ts). [Conversation storage](conversation/) keeps state across turns. [Transport](transport/) handles HTTP and public errors.

## Shared contracts and helpers

- [Agent runtime](types/runtime.ts) connects a thread to its execution backend. [Turn contracts](types/turn.ts) describe each step and its trajectory. [AI SDK session tools](types/ai-sdk.ts) describe the operations shared by the catalog, registry and model session.
- [Approval contracts](types/approval.ts) describe configuration, pending requests and user decisions. [Confirmation](tools/confirmation.ts) tracks live handlers and pauses execution.
- [Run results](types/result.ts) own the shared turn accounting and public results. [Conversation events](types/events.ts) define finish reasons and trace entries. [Turn completion](agent/turn.ts) constructs the result. The [run context](agent/run-context.ts) reports that same result after persistence and lock release.
- [Tool declarations](types/tool.ts) define the handler signatures and invocation context. [Provider contracts](types/provider.ts) define model requests and responses. [Inference helpers](providers/inference.ts) extract usage and retain rejected calls.
- [Input snapshots](utils/input.ts), [JSON helpers](utils/json.ts), [observers](utils/observe.ts) and [schema validation](utils/validate.ts) have no dependency on the agent. Keep the browser history entry self-contained, including its [byte accounting](context/outputs.ts).

## Where to make a change

- For a business rule, change the application's tool or policy. For tool definitions and catalog entries, see [registration](tools/registry.ts). [Access checks](tools/access.ts) determine visibility and [standalone bindings](tools/binding.ts) connect operations to protocol adapters.
- For tool execution, follow [validated arguments](tools/arguments.ts) through [terminal handlers](tools/terminal.ts) to [call outcomes](tools/outcomes.ts).
- For [event and trace shapes](types/events.ts), see how [observation](conversation/observation.ts) records a [model sample](types/usage.ts). For atomic account updates, see [budget storage](usage/budget-store.ts).
- For tool selection within a turn, see [managed tools](providers/ai-sdk/managed-tools.ts) and [structured tools](agent/structured-tools.ts).
- For [model defaults](providers/models.ts) and provider formats, see [AI SDK](providers/ai-sdk/), [Cloudflare](providers/cloudflare/), [OpenRouter](providers/openrouter/), [Vercel AI Gateway](providers/vercel/) and [Responses](providers/responses.ts).
- For public imports, check [package exports](../package.json) and the [entry point tests](../test/entrypoints.test.mjs). Keep behavior specs beside the implementation.
