import test from 'node:test';
import assert from 'node:assert/strict';
import { trace } from '@opentelemetry/api';
import { openTelemetry } from '@agent-inside/otel';

test('overlapping runs isolate parents and close every span despite telemetry failures', () => {
  const spans = [],
    counts = [],
    times = [];
  const tracer = {
    startSpan(name, _, parent) {
      const span = {
        name,
        parent: trace.getSpan(parent),
        ended: 0,
        attributes: {},
        setAttribute(k, v) {
          this.attributes[k] = v;
        },
        setStatus() {
          throw Error('offline');
        },
        end() {
          this.ended++;
        },
      };
      spans.push(span);
      return span;
    },
  };
  const meter = {
    createHistogram: () => ({ record: ms => times.push(ms) }),
    createCounter: () => ({ add: n => counts.push(n) }),
  };
  const emit = openTelemetry({ tracer, meter });
  for (const runId of ['a', 'b']) {
    emit({ type: 'run.started', runId });
    emit({ type: 'stage.started', runId, stepId: 1, stage: 'generate' });
  }
  emit({
    type: 'stage.completed',
    runId: 'b',
    stepId: 1,
    status: 'failed',
    stage: 'generate',
    model: 'local',
    tokens: 10,
    durationMs: 12,
    prompt: 'secret',
  });
  emit({ type: 'tool.started', runId: 'b', stepId: 2, name: 'stock', args: 'secret' });
  emit({ type: 'tool.completed', runId: 'b', stepId: 2, status: 'completed', durationMs: 7 });
  emit({ type: 'run.completed', runId: 'b', status: 'error', totalTokens: 10, durationMs: 40 });
  emit({ type: 'run.completed', runId: 'a', status: 'cancelled', totalTokens: 0, durationMs: 50 });
  assert.equal(spans.length, 5);
  assert.equal(spans[1].parent, spans[0]);
  assert.equal(spans[3].parent, spans[2]);
  assert.equal(spans[4].parent, spans[2]);
  assert.equal(spans[3].attributes['gen_ai.request.model'], 'local');
  assert.ok(spans.every(span => span.ended === 1));
  assert.doesNotMatch(JSON.stringify(spans), /secret/);
  assert.deepEqual(counts, [10]);
  assert.deepEqual(times, [12, 7, 40, 50]);
});

import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { localProvider } from '../../../../examples/typescript/support/local-provider.mjs';

test('exporter failures cannot alter a real run or expose its message', async () => {
  const sent = [];
  let ended = 0;
  const tracer = {
    startSpan(name) {
      sent.push(name);
      return {
        setAttribute(key, value) {
          sent.push([key, value]);
          throw Error('offline');
        },
        end() {
          ended++;
          throw Error('offline');
        },
      };
    },
  };
  const meter = {
    createCounter() {
      throw Error('offline');
    },
    createHistogram() {
      throw Error('offline');
    },
  };
  const agent = createAgent({ model: aiSdk(localProvider) });
  const result = await agent.run('private question', { onEvent: openTelemetry({ tracer, meter }) });
  assert.equal(result.finishReason, 'completed');
  assert.ok(ended > 1);
  assert.equal(ended, sent.filter(value => typeof value === 'string').length);
  assert.doesNotMatch(JSON.stringify(sent), /private question/);
});

test('rejected sink promises never escape the observer', async () => {
  async function fail() {
    throw Error('unreachable');
  }
  const observe = openTelemetry({
    tracer: { startSpan: () => ({ setAttribute: fail, end: fail }) },
    meter: { createCounter: () => ({ add: fail }), createHistogram: () => ({ record: fail }) },
  });
  observe({ type: 'run.started', runId: 'a' });
  observe({ type: 'stage.completed', runId: 'a', stage: 'generate', tokens: 3 });
  observe({ type: 'run.completed', runId: 'a', status: 'completed', totalTokens: 3 });
  await new Promise(resolve => setImmediate(resolve));
});
