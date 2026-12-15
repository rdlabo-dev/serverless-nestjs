# @agent-inside/otel

Configure your OpenTelemetry SDK in the host before creating the observer.

```sh
npm install @agent-inside/core@0.1.0 @agent-inside/otel@0.1.0 '@opentelemetry/api@^1.10.0'
```

```ts
import { createAgent } from '@agent-inside/core';
import { openTelemetry } from '@agent-inside/otel';

const agent = createAgent({ provider, tools, onEvent: openTelemetry() });
```

Pass `{ tracer, meter }` to use specific instruments. The observer captures the active context at run start. It records run, stage and tool spans, elapsed milliseconds and stage token counts. Cancellation closes remaining spans. Tool and model names are visible. Keep identifiers free of user data. Prompts, responses, tenant IDs, arguments and exception messages are omitted.

Telemetry is best effort. Use the usage ledger for billing.
