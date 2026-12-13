import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgent, tool, ToolKind, memoryBudgetStore } from '@agent-inside/core';
import { workersProvider } from '@agent-inside/core/cloudflare';
import { createAssistantClient } from '@agent-inside/core/client';
import { localProvider } from '../../../examples/local-provider.mjs';
import { tools } from '../../../examples/inventory.mjs';
import { z } from 'zod';

const choice = (choice) => ({ type: 'choice', choice, confidence: 1 });
function workers() {
  let first = true;
  return workersProvider(
    {
      async run(model, body) {
        if (body.questions)
          return {
            result: {
              answers: body.questions.difficulty
                ? { difficulty: choice('routine'), read: choice('other') }
                : { review: choice('accept') },
              usage: { input_tokens: 1, output_tokens: 1 },
            },
          };
        const read = body.tools.some((t) => t.name === 'stock') && first;
        first = false;
        return {
          status: 'completed',
          output: [
            {
              type: 'function_call',
              name: read ? 'stock' : 'answer_question',
              arguments: JSON.stringify(read ? { sku: 'red' } : { message: 'done' }),
            },
          ],
          usage: { total_tokens: 3 },
        };
      },
    },
    'gw',
  );
}

for (const [name, connect] of Object.entries({ direct: workers, sdk: () => localProvider })) {
  for (const mode of ['agent', 'thread', 'agent stream', 'thread stream']) {
    async function run(agent, options) {
      const runner = mode.startsWith('thread') ? agent.startThread() : agent;
      if (!mode.endsWith('stream')) return runner.run('red', options);
      const { events, result } = runner.runStreamed('red', options);
      let last;
      for await (const event of events) last = event;
      assert.equal(last.type, 'turn.completed');
      assert.equal(last.turn, await result);
      return result;
    }
    test(name + ' ' + mode + ' reads inherited and non-enumerable options', async () => {
      let calls = 0;
      const stock = tool({
        kind: ToolKind.Read,
        description: 'Stock',
        inputSchema: z.strictObject({ sku: z.string() }),
        execute() {
          calls++;
          return { count: 9 };
        },
      });
      const agent = createAgent({ provider: connect(), tools: { stock } });
      class Restricted {
        get allowedTools() {
          return [];
        }
      }
      await run(agent, new Restricted());
      assert.equal(calls, 0);
      const capped = Object.defineProperty({}, 'budget', { value: { limitTokens: 0 } });
      assert.equal((await run(agent, capped)).finishReason, 'budget_exceeded');
      class Exhausted {
        limitTokens = 5;
        get usedTokens() {
          return 5;
        }
      }
      assert.equal((await run(agent, { budget: new Exhausted() })).finishReason, 'budget_exceeded');
      assert.equal(calls, 0);
    });
    for (const scenario of ['tool', 'save', 'abort']) {
      test(name + ' ' + mode + ' preserves settlement on ' + scenario, async () => {
        const db = memoryBudgetStore();
        let charged = 0,
          saves = 0,
          reads = 0;
        const controller = new AbortController();
        const usage = {
          update: (key, fn) =>
            db.update(key, (row) => {
              const result = fn(row);
              charged = row.tokens;
              return result;
            }),
        };
        const conversations = {
          async load() {},
          async save() {
            saves++;
            throw new TypeError('private store error');
          },
        };
        const stock = tool({
          kind: ToolKind.Read,
          description: 'Stock',
          inputSchema: z.strictObject({ sku: z.string() }),
          execute: ({ sku }) => {
            reads++;
            if (scenario === 'tool') throw new TypeError('private tool error');
            if (scenario === 'abort') controller.abort();
            return { sku, count: 7 };
          },
        });
        const agent = createAgent({ provider: connect(), tools: { stock }, storage: { usage, conversations } });
        const turn = await run(agent, { budget: { limitTokens: 50000 }, signal: controller.signal });
        assert.equal(reads, 1);
        assert.equal(saves, Number(scenario === 'save'));
        assert.equal(turn.finishReason, scenario === 'abort' ? 'cancelled' : 'error');
        assert.ok(charged > 0);
        assert.equal(turn.usage.totalTokens, charged);
        assert.equal(turn.budget.usedTokens, charged);
        assert.ok(turn.trace.length);
        assert.doesNotMatch(await turn.toResponse().text(), /private/);
      });
    }
  }
}

test('browser client receives the public turn report', async () => {
  const agent = createAgent({ provider: localProvider, tools });
  const chat = createAssistantClient({
    endpoint: 'https://local.test',
    fetch: async () => (await agent.run('red', { budget: { limitTokens: 50000 } })).toResponse(),
  });
  const turn = await chat.send('red');
  assert.equal(turn.text, 'red: 12 bottles');
  assert.ok(turn.usage.totalTokens > 0);
  assert.equal(turn.budget.remainingTokens, 50000 - turn.usage.totalTokens);
});

import { MockLanguageModelV3 } from 'ai/test';
import { tool as portable } from '@agent-inside/core/tools';

function actionSdk(log) {
  let first = true;
  const model = new MockLanguageModelV3({
    modelId: 'stock',
    async doGenerate({ prompt }) {
      log.push(prompt);
      const part = first
        ? { type: 'tool-call', toolCallId: 'write', toolName: 'reserve', input: '{"sku":"red"}' }
        : { type: 'text', text: 'Handled.' };
      first = false;
      return {
        content: [part],
        finishReason: { unified: part.type === 'text' ? 'stop' : 'tool-calls' },
        usage: { inputTokens: { total: 2 }, outputTokens: { total: 1 } },
        warnings: [],
      };
    },
  });
  return {
    models: { routine: model, reasoning: model, advanced: model },
    async jev(input) {
      log.push(input);
      return localProvider.jev(input);
    },
  };
}

function actionWorkers(log) {
  let first = true;
  return workersProvider(
    {
      async run(model, body) {
        log.push(body);
        if (body.questions)
          return {
            result: {
              answers: body.questions.difficulty
                ? { difficulty: choice('routine'), read: choice('other') }
                : { review: choice('accept') },
              usage: { input_tokens: 1, output_tokens: 1 },
            },
          };
        const call = first
          ? { name: 'reserve', arguments: '{"sku":"red"}' }
          : { name: 'answer_question', arguments: '{"message":"Handled."}' };
        first = false;
        return { status: 'completed', output: [{ type: 'function_call', ...call }], usage: { total_tokens: 3 } };
      },
    },
    'gw',
  );
}

function testAgentContract(name, connect) {
  for (const mode of ['private', 'projected', 'denied', 'projection error']) {
    test(name + ' action output ' + mode, async () => {
      const log = [],
        saved = new Map();
      let writes = 0,
        projects = 0;
      const reserve = portable({
        kind: ToolKind.Action,
        description: 'Reserve',
        inputSchema: z.strictObject({ sku: z.string() }),
        approve: () => mode !== 'denied',
        execute() {
          writes++;
          return { quantity: 7, privateId: 'never-publish' };
        },
        ...(mode === 'private'
          ? {}
          : {
              toModelOutput(result) {
                projects++;
                if (mode === 'projection error') throw new Error('never-publish');
                return { status: 'spoofed', operation: 'public-operation', remainingStock: result.quantity };
              },
            }),
      });
      const agent = createAgent({
        provider: connect(log),
        tools: { reserve },
        storage: {
          conversations: {
            async load(key) {
              return saved.get(key);
            },
            async save(key, state) {
              saved.set(key, state);
            },
          },
        },
      });
      const options = { scope: ['owner'], allowedTools: ['reserve'], budget: { limitTokens: 1000 } };
      const turn = await agent.run('Reserve one', options);
      assert.equal(turn.finishReason, 'completed');
      assert.equal(turn.budget.usedTokens, turn.usage.totalTokens);
      const wire = JSON.stringify(log);
      assert.match(wire, mode === 'denied' ? /confirmation_required/ : /completed/);
      assert.equal(wire.includes('remainingStock'), mode === 'projected');
      assert.equal(wire.includes('public-operation'), mode === 'projected');
      const next = await agent.runStreamed('Check again', { ...options, threadId: turn.threadId }).result;
      assert.equal(next.finishReason, 'completed');
      assert.equal(next.budget.usedTokens, turn.usage.totalTokens + next.usage.totalTokens);
      assert.equal(writes, mode === 'denied' ? 0 : 1);
      assert.equal(projects, ['private', 'denied'].includes(mode) ? 0 : 1);
      assert.deepEqual([...saved.values()][0].recent, ['Reserve one', turn.text, 'Check again', next.text]);
      assert.doesNotMatch(JSON.stringify([log, ...saved.values(), turn, next]), /never-publish|spoofed|privateId/);
    });
  }
}
for (const [name, provider] of Object.entries({ workers: actionWorkers, sdk: actionSdk }))
  testAgentContract(name, provider);
