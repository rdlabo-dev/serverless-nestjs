import { workersProvider } from '@agent-inside/core/cloudflare';
import { direct } from './direct.mjs';
import { fixture, instructions, tasks } from '../../eval/cases.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';

test('stream announces an offered tool only, then cancellation prevents review and dispatch', async () => {
  const controller = new AbortController();
  const notices = [], calls = [], requests = [];
  const provider = workersProvider({
    async run(_, body) {
      requests.push(body);
      const item = { type: 'function_call', name: 'active', arguments: '{"day":0}' };
      const events = [
        { type: 'response.output_item.added', item: { ...item, name: 'unknown' } },
        { type: 'response.output_item.added', item },
        { type: 'response.completed', response: { status: 'completed', usage: { total_tokens: 9 }, output: [item] } },
      ];
      return new Response(events.map(e => 'data: ' + JSON.stringify(e) + '\n\n').join('')).body;
    },
  }, 'qa');
  await assert.rejects(direct({
    provider, tools: fixture(tasks[0], calls), instructions, question: tasks[0].question,
    limits: { maxSteps: 2, maxTokens: 12000, maxParallelReads: 1 },
    signal: controller.signal,
    async selected(...args) {
      notices.push(args);
      controller.abort();
    },
  }), { name: 'AbortError' });
  assert.deepEqual(notices, [['active']]);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].stream, true);
  assert.deepEqual(calls, []);
});

test('a running Workers read receives the signal and cancellation prevents another generation', async () => {
  const controller = new AbortController();
  const { defineTool } = await import('@agent-inside/core/structured');
  const { z } = await import('zod');
  const { replay } = await import('../../eval/replay.mjs');
  let received, generations = 0;
  const stock = defineTool({
    name: 'stock', description: 'Count stock', inputSchema: z.strictObject({}),
    execute(_, { abortSignal }) {
      received = abortSignal;
      controller.abort();
      return 1;
    },
  });
  const provider = replay({ next() { generations++; return { name: 'stock', args: {} }; } }, true);
  await assert.rejects(direct({ provider, tools: { stock }, instructions, question: 'Stock?',
    limits: { maxSteps: 2 }, signal: controller.signal }), { name: 'AbortError' });
  assert.equal(received, controller.signal);
  assert.equal(generations, 1);
});

test('non-finite limits cannot become absent during JSON encoding', async () => {
  let calls = 0;
  const provider = workersProvider({ async run() { calls++; return {}; } }, 'qa');
  for (const key of ['maxParallelReads', 'maxTokens', 'maxSteps']) {
    for (const value of [NaN, Infinity, -Infinity]) {
      await assert.rejects(direct({
        provider, tools: {}, instructions, question: 'Total?',
        limits: { maxSteps: 1, [key]: value }, signal: new AbortController().signal,
      }), { code: 'invalid_limit' });
    }
  }
  assert.equal(calls, 0);
});
