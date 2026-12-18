# @agent-inside/otel

When “For six?” takes longer than the first lookup, trace the follow-up
to see how much time went into model calls and the tool itself.

Configure your OpenTelemetry SDK in the host before creating the observer.

```sh
npm install @agent-inside/core @agent-inside/otel '@opentelemetry/api@^1.10.0'
```

Keep your existing [provider and tools](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/typescript/api.md#create-an-agent) and add `onEvent` when creating the agent.
For AI SDK providers, use `aiSdk(provider)` from `@agent-inside/core/ai-sdk` as the model.

```ts
import { createAgent } from '@agent-inside/core';
import { openTelemetry } from '@agent-inside/otel';

const agent = createAgent({ model, tools });
await agent.run(message, { onEvent: openTelemetry() });
```

Pass `{ tracer, meter }` to use specific instruments. The observer captures the active context at run start. It records run, stage and tool spans, elapsed milliseconds and stage token counts. Cancellation closes remaining spans. Tool and model names are visible. Keep identifiers free of user data. Prompts, responses, tenant IDs, arguments and exception messages are omitted.

Telemetry is best effort. Use the usage ledger for billing.

## Upgrading tools

Treat tool events as telemetry. Use the application journal for write recovery and keep private previews out of spans.
See the [breaking changes and migration guide](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/typescript/tool-migration.md).
