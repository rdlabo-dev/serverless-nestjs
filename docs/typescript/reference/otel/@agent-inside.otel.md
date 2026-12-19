[**@agent-inside/otel**](README.md)

---

# @agent-inside/otel

## Functions

### openTelemetry()

```ts
function openTelemetry(options?: object): (event: AgentEvent) => void;
```

Creates an `onEvent` listener for `agent.run` and `agent.runStreamed` that records spans, durations and token counts.

#### Parameters

| Parameter         | Type                                          |
| ----------------- | --------------------------------------------- |
| `options?`        | \{ `meter?`: `Meter`; `tracer?`: `Tracer`; \} |
| `options.meter?`  | `Meter`                                       |
| `options.tracer?` | `Tracer`                                      |

#### Returns

(`event`: `AgentEvent`) => `void`
