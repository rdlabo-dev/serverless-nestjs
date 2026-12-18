import type { AgentEvent } from '@agent-inside/core';
import {
  context,
  metrics,
  SpanStatusCode,
  trace,
  type Context,
  type Meter,
  type Span,
  type Tracer,
} from '@opentelemetry/api';

interface ActiveRun {
  span: Span;
  context: Context;
  steps: Map<number, Span>;
}

function optional<T>(work: () => T): T | undefined {
  try {
    const value = work();
    // Custom sinks may return a promise from a void callback.
    if (value && typeof value === 'object' && 'then' in value) {
      void Promise.resolve(value).catch(() => {});
      return undefined;
    }
    return value;
  } catch {
    return undefined;
  }
}

function finish(span: Span, status: string, timestamp: number) {
  optional(() => span.setAttribute('agent.status', status));
  if (status === 'failed' || status === 'error') optional(() => span.setStatus({ code: SpanStatusCode.ERROR }));
  optional(() => span.end(timestamp));
}

/** Subscribe through createAgent({ onEvent: openTelemetry() }). */
export function openTelemetry(options: { tracer?: Tracer; meter?: Meter } = {}): (event: AgentEvent) => void {
  const name = '@agent-inside/otel';
  const tracer = options.tracer ?? optional(() => trace.getTracer(name));
  const meter = options.meter ?? optional(() => metrics.getMeter(name));
  const duration = optional(() => meter?.createHistogram('agent.duration', { unit: 'ms' }));
  const tokens = optional(() => meter?.createCounter('agent.tokens', { unit: 'token' }));
  const runs = new Map<string, ActiveRun>();

  function record(event: AgentEvent) {
    const { runId, timestamp } = event;
    if (event.type === 'run.started') {
      if (!tracer || runs.has(runId)) return;
      const parent = event.parentRunId && runs.get(event.parentRunId);
      const base = parent ? parent.context : context.active();
      const span = optional(() => tracer.startSpan('agent.run', { startTime: timestamp }, base));
      if (!span) return;
      runs.set(runId, { span, context: optional(() => trace.setSpan(base, span)) ?? base, steps: new Map() });
      return;
    }
    const run = runs.get(runId);
    if (event.type === 'run.completed') {
      runs.delete(runId);
      if (run) {
        for (const span of run.steps.values()) finish(span, 'cancelled', timestamp);
        optional(() => run.span.setAttribute('agent.tokens', event.totalTokens));
        finish(run.span, event.status, timestamp);
      }
      optional(() => duration?.record(event.durationMs, { operation: 'run', status: event.status }, run?.context));
      return;
    }
    if (event.type === 'stage.completed' || event.type === 'tool.completed') {
      const operation = event.type === 'stage.completed' ? event.stage : 'tool';
      const span = run?.steps.get(event.stepId);
      run?.steps.delete(event.stepId);
      if (event.type === 'stage.completed') {
        optional(() => tokens?.add(event.tokens, { operation }, run?.context));
        if (span) {
          optional(() => span.setAttribute('agent.tokens', event.tokens));
          if (event.model) optional(() => span.setAttribute('gen_ai.request.model', event.model!));
        }
      }
      if (span) finish(span, event.status, timestamp);
      optional(() => duration?.record(event.durationMs, { operation, status: event.status }, run?.context));
      return;
    }
    if (run && tracer && (event.type === 'stage.started' || event.type === 'tool.started')) {
      const parent = event.parentStepId && run.steps.get(event.parentStepId);
      const base = parent ? trace.setSpan(run.context, parent) : run.context;
      const operation = event.type === 'stage.started' ? event.stage : 'tool';
      const span = optional(() => tracer.startSpan('agent.' + operation, { startTime: timestamp }, base));
      if (!span) return;
      run.steps.set(event.stepId, span);
      if (event.type === 'tool.started') optional(() => span.setAttribute('agent.tool.name', event.name));
    }
  }
  return event => {
    optional(() => record(event));
  };
}
