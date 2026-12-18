import { defineTerminalTool } from '../dist/tools/terminal.js';
import { threadSnapshot } from '../dist/context/snapshot.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { memorySchemas, storedCheckpoint } from '@agent-inside/core/context/schema';
import { messageHistory } from '@agent-inside/core';
import { textPage } from '@agent-inside/core/context';
import { aiSdk, aiSdkDecisions } from '@agent-inside/core/ai-sdk';
import { MockLanguageModelV3 } from 'ai/test';

test('only server storage restores retained statements', () => {
  const saved = { through: 'reply-key', summary: 'Stock', constraints: ['Red only'] };
  assert.deepEqual(storedCheckpoint.parse(saved), saved);
  const { checkpoint } = memorySchemas({ maxIdLength: 32, maxTextLength: 512 });
  assert.deepEqual(checkpoint.parse(saved), { through: saved.through, summary: saved.summary });
  for (const constraints of [Array(9).fill('red'), ['x'.repeat(1025)], ['']])
    assert.equal(storedCheckpoint.safeParse({ ...saved, constraints }).success, false);
});

const rows = [
  { id: 'a', role: 'assistant', content: 'unpaired' },
  { id: 'b', role: 'user', content: 'first' },
  { id: 'c', role: 'assistant', content: 'reply' },
  { id: 'd', role: 'user', content: 'next' },
  { id: 'e', role: 'assistant', content: 'answer' },
];
test('message history binds one request and translates checkpoints only at complete reply boundaries', async () => {
  const history = messageHistory(rows, { through: 'c', summary: 'earlier' });
  const state = threadSnapshot.decode(await history.conversations.load('one'));
  assert.deepEqual(state.history.messages, ['first', 'reply', 'next', 'answer']);
  assert.equal(state.checkpoint.through, '1');
  await assert.rejects(history.conversations.load('other'));
  await assert.rejects(history.conversations.save('other', state));
  await history.conversations.save(
    'one',
    threadSnapshot.encode({
      ...state,
      checkpoint: { through: '3', summary: 'updated' },
    }),
  );
  assert.deepEqual(history.checkpoint(), { through: 'e', summary: 'updated' });
  const missing = messageHistory(rows, { through: 'gone', summary: 'stale' });
  assert.equal(threadSnapshot.decode(await missing.conversations.load('one')).checkpoint, undefined);
  assert.throws(() => messageHistory([...rows, ...rows]));
});

test('model decisions keep usage for both valid and invalid choices', async () => {
  for (const choice of ['accept', 'wrong']) {
    const model = new MockLanguageModelV3({
      modelId: 'reviewer',
      doGenerate: async () => ({
        content: [{ type: 'text', text: JSON.stringify({ review: choice }) }],
        finishReason: { unified: 'stop' },
        usage: { inputTokens: { total: 5 }, outputTokens: { total: 2 } },
        warnings: [],
      }),
    });
    const { models, jev } = aiSdk(model);
    for (const tier of ['routine', 'reasoning', 'advanced']) assert.equal(models[tier], model);
    const result = await jev({
      state: {},
      questions: {
        review: {
          type: 'choice',
          instructions: 'Check',
          criteria: { accept: 'yes', reject: 'no' },
        },
      },
    });
    assert.equal(result.tokens, 7);
    assert.equal(result.answers?.review.choice, choice === 'accept' ? choice : undefined);
  }
});

import { ToolKind } from '@agent-inside/core';
import { createAgent } from '@agent-inside/core';
import { tool } from '@agent-inside/core';
import { pageToolResult } from '@agent-inside/core/tools';
import { z } from 'zod';

function completion(part) {
  return {
    content: [part],
    finishReason: { unified: part.type === 'text' ? 'stop' : 'tool-calls' },
    usage: { inputTokens: { total: 2 }, outputTokens: { total: 1 } },
    warnings: [],
  };
}

test('steering before the first generation invalidates the original read selection', async () => {
  const { localProvider } = await import('../../../../examples/typescript/support/local-provider.mjs');
  const seen = [];
  const model = new MockLanguageModelV3({
    modelId: 'local',
    async doGenerate({ tools, toolChoice, prompt }) {
      seen.push({ names: tools?.map(tool => tool.name), choice: toolChoice?.type, prompt });
      return completion({ type: 'text', text: 'Ready' });
    },
  });
  const read = description => tool({ kind: ToolKind.Read, description, inputSchema: z.object({}), execute: () => 1 });
  const agent = createAgent({
    model: aiSdk({ models: { routine: model, reasoning: model, advanced: model }, jev: localProvider.jev }),
    tools: { stock: read('Check stock'), sales: read('Check sales') },
  });
  const stream = agent.runStreamed('Check stock');
  assert.equal(stream.steer('Check sales instead'), true);
  const turn = await stream.result;
  assert.match(JSON.stringify(seen[0].prompt), /Check sales instead/);
  assert.ok(seen[0].names.includes('sales'));
  assert.notEqual(seen[0].choice, 'required');
  assert.equal(turn.finishReason, 'completed');
});

test('AI SDK decisions require high confidence to resolve a constraint before generation', async () => {
  const { structuredRuntime } = await import('../dist/agent/structured.js');
  for (const confidence of [0.9, 0.89, null]) {
    const jev = aiSdkDecisions(
      new MockLanguageModelV3({
        doGenerate: async ({ responseFormat }) =>
          completion({
            type: 'text',
            text: JSON.stringify(
              responseFormat.schema.properties.difficulty
                ? {
                    difficulty: { choice: 'routine', confidence: 1 },
                    constraint: { choice: 'closed', confidence },
                  }
                : { review: 'accept' },
            ),
          }),
      }),
    );
    let generations = 0;
    const assistant = structuredRuntime({
      models: { routine: 'local', reasoning: 'local', advanced: 'local' },
      jev,
      constraints: { closed: { description: 'Office is closed', reply: 'closed' } },
      tools: [defineTerminalTool('info', 'Info', z.object({}), () => 'info')],
      async transport() {
        generations++;
        return { status: 'calls', calls: [{ name: 'info', args: {} }], tokens: 1 };
      },
      unavailable: () => 'offline',
      exhausted: () => 'stop',
    });
    const result = await assistant.ask('Is the office closed?');
    assert.equal(result.reply, confidence === 0.9 ? 'closed' : 'info');
    assert.equal(generations, confidence === 0.9 ? 0 : 1);
  }
});

test('routing honors confidence and allows a selected read to finish paging without forcing another call', async () => {
  for (const [confidence, stable] of [
    [1, false],
    [1, true],
    [0.3, false],
    [null, false],
  ]) {
    const jev = aiSdkDecisions(
      new MockLanguageModelV3({
        modelId: 'judge',
        doGenerate: async ({ responseFormat }) =>
          completion({
            type: 'text',
            text: JSON.stringify(
              responseFormat.schema.properties.difficulty
                ? { difficulty: { choice: 'routine', confidence }, read: { choice: 'stock', confidence } }
                : { review: 'accept' },
            ),
          }),
      }),
    );
    const seen = [];
    let cursor = null;
    let count = 0;
    function model(modelId) {
      return new MockLanguageModelV3({
        modelId,
        async doGenerate({ tools, toolChoice }) {
          seen.push({ modelId, names: tools?.map(t => t.name) ?? [], choice: toolChoice?.type });
          return completion(
            count === 2 || !tools?.length
              ? { type: 'text', text: 'done' }
              : {
                  type: 'tool-call',
                  toolName: 'stock',
                  toolCallId: crypto.randomUUID(),
                  input: JSON.stringify({ cursor }),
                },
          );
        },
      });
    }
    const stock = tool({
      kind: ToolKind.Read,
      description: 'Look up stock',
      inputSchema: z.object({ cursor: (stable ? z.number() : z.string()).nullable() }),
      async execute(input) {
        count++;
        const page = stable
          ? textPage('a'.repeat(9500), input.cursor ?? 0)
          : await pageToolResult(['a'.repeat(9500)], input.cursor);
        cursor = stable ? page.nextOffset : page.nextCursor;
        return page;
      },
    });
    const agent = createAgent({
      model: aiSdk({
        models: { routine: model('cheap'), reasoning: model('mid'), advanced: model('top') },
        jev,
      }),
      tools: { stock },
    });
    const turn = await agent.run('list stock');
    assert.equal(turn.finishReason, 'completed');
    assert.equal(seen[0].modelId, confidence === 1 ? 'cheap' : 'mid');
    assert.equal(count, 2);
    assert.deepEqual(seen[1].names, ['stock']);
    assert.notEqual(seen[1].choice, 'required');
    assert.deepEqual(seen[2].names, ['stock']);
    assert.notEqual(seen[2].choice, 'required');
  }
});

test('aborting a turn cancels the decision request before any generation', async () => {
  const controller = new AbortController();
  let generated = 0;
  let cancelled = false;
  const jev = aiSdkDecisions(
    new MockLanguageModelV3({
      modelId: 'judge',
      async doGenerate({ abortSignal }) {
        controller.abort();
        cancelled = abortSignal?.aborted;
        throw controller.signal.reason;
      },
    }),
  );
  const model = new MockLanguageModelV3({
    async doGenerate() {
      generated++;
      throw new Error();
    },
  });
  const agent = createAgent({
    model: aiSdk({ models: { routine: model, reasoning: model, advanced: model }, jev }),
  });
  await agent.run('hello', { signal: controller.signal });
  assert.equal(cancelled, true);
  assert.equal(generated, 0);
});

test('a comparison uses all three current pages and no superseded records', async () => {
  for (const changed of [false, true]) {
    const records = Array.from({ length: 100 }, (_, id) => ({
      id,
      label: 'x'.repeat(150),
      price: id === 0 ? 1 : id === 99 ? 99 : 50,
    }));
    let count = 0;
    const prompts = [];
    const model = new MockLanguageModelV3({
      modelId: 'inventory',
      async doGenerate({ prompt }) {
        prompts.push(JSON.stringify(prompt));
        const pages = prompt.filter(m => m.role === 'tool').flatMap(m => m.content.map(p => p.output.value));
        const cursor = pages.at(-1)?.nextCursor ?? null;
        if (!pages.length || cursor)
          return completion({
            type: 'tool-call',
            toolName: 'stock',
            toolCallId: crypto.randomUUID(),
            input: JSON.stringify({ cursor }),
          });
        const rows = JSON.parse(pages.map(p => p.text).join(''));
        return completion({ type: 'text', text: [rows.length, rows[0].price, rows.at(-1).price].join('/') });
      },
    });
    const stock = tool({
      kind: ToolKind.Read,
      description: 'Look up stock',
      inputSchema: z.strictObject({}),
      paginate: true,
      async execute() {
        count++;
        return changed && count === 1 ? ['obsolete', ...records] : records;
      },
    });
    async function jev({ questions }) {
      return {
        tokens: 1,
        answers: Object.fromEntries(
          Object.keys(questions).map(key => [
            key,
            {
              type: 'choice',
              choice: key === 'difficulty' ? 'routine' : key === 'read' ? 'stock' : 'accept',
              confidence: 1,
            },
          ]),
        ),
      };
    }
    const agent = createAgent({
      model: aiSdk({ models: { routine: model, reasoning: model, advanced: model }, jev }),
      tools: { stock },
      ...(changed && { limits: { maxSteps: 5 } }),
    });
    const turn = await agent.run('Compare the first and last prices');
    assert.equal(turn.text, '100/1/99');
    assert.equal(count, changed ? 4 : 3);
    assert.doesNotMatch(prompts.at(-1), /obsolete|outputOmitted/);
  }
});

test('host history preserves long pending and recent messages across the reply cursor', async () => {
  const text = '🍷'.repeat(513);
  const transcript = Array.from({ length: 10 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user',
    id: String(i),
    content: text + i,
  }));
  const history = messageHistory(transcript, { through: '1', summary: 'old' });
  const state = threadSnapshot.decode(await history.conversations.load('key'));
  assert.equal(state.checkpoint.through, '1');
  assert.deepEqual(
    [...state.pending, ...state.recent],
    transcript.slice(2).map(row => row.content),
  );
  assert.equal(Array.from(state.history.messages.at(-1)).length, 512);
});
