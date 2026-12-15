# @agent-inside/otel

Install with `@agent-inside/core` and `@opentelemetry/api`. Configure your OpenTelemetry SDK in the host before creating the observer.

```ts
import { createAgent } from '@agent-inside/core';
import { openTelemetry } from '@agent-inside/otel';

const agent = createAgent({ provider, tools, onEvent: openTelemetry() });
```

Pass `{ tracer, meter }` to use specific instruments. The observer captures the active context at run start. It records run, stage and tool spans, elapsed milliseconds and stage token counts. Cancellation closes remaining spans. Tool and model names are visible. Keep identifiers free of user data. Prompts, responses, tenant IDs, arguments and exception messages are omitted.

Telemetry is best effort. Use the usage ledger for billing.
