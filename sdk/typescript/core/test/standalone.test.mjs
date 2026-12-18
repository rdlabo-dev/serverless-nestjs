import assert from 'node:assert/strict';
import test from 'node:test';
import { MockLanguageModelV3 } from 'ai/test';
import { z } from 'zod';
import { tool } from '@agent-inside/core';
import { registerTools } from '../dist/providers/ai-sdk/registry.js';
import { modelAssistant } from '../dist/providers/ai-sdk/model-session.js';

function stockAssistant(model, onUsage) {
  return modelAssistant({
    model,
    onUsage,
    contextBytes: 8192,
    tools: registerTools({
      stock: {
        tool: tool({
          kind: 'read',
          description: 'Read current bottle count by SKU',
          inputSchema: z.strictObject({ sku: z.string() }),
          execute: async ({ sku }) => ({ sku, count: sku === 'red' ? 12 : 0, internalId: 42 }),
        }),
        retain: ({ sku, count }) => ({ sku, count }),
        references: ({ internalId }) => internalId,
      },
    }).catalog,
  });
}

test('Node: AI SDK tool feedback, usage and restored state without Workers bindings', async () => {
  const prompts = [];
  const usage = [];
  const model = new MockLanguageModelV3({
    async doGenerate({ prompt }) {
      prompts.push(prompt);
      const lookup = prompts.length === 1;
      return {
        content: lookup
          ? [{ type: 'tool-call', toolCallId: 'c1', toolName: 'stock', input: '{"sku":"red"}' }]
          : [{ type: 'text', text: '12' }],
        finishReason: { unified: lookup ? 'tool-calls' : 'stop', raw: undefined },
        usage: {
          inputTokens: { total: 5, noCache: 5, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 2, text: 2, reasoning: 0 },
        },
        warnings: [],
      };
    },
  });
  const assistant = stockAssistant(model, n => usage.push(n));
  const session = assistant.open();
  assert.equal(await session.send('stock?'), '12');
  const output = prompts[1].at(-1).content[0];
  assert.equal(output.toolCallId, 'c1');
  assert.equal(output.output.value.count, 12);
  const state = JSON.parse(JSON.stringify(session.state()));
  assert.equal(state.observations[0].references[0].value, 42);
  await assistant.open(state).send('repeat');
  assert.doesNotMatch(JSON.stringify(prompts[2]), /internalId|references/);
  assert.match(JSON.stringify(prompts[2]), /stock/);
  assert.deepEqual(usage, [7, 7, 7]);
});

test('public ask API checks actions and replies, then returns a metered conversation', async () => {
  const { fixtureAgent: createAgent } = await import('./runtime-fixture.mjs');
  const { openRouterJev } = await import('@agent-inside/core/openrouter');
  const { tools } = await import('../../../../examples/typescript/support/inventory.mjs');
  const checks = [];
  const jev = openRouterJev({
    async create({ decisionsRequest: { questions, state } }) {
      const key = questions.difficulty ? 'difficulty' : 'review';
      checks.push(key === 'difficulty' ? key : state.proposal.calls ? 'action' : 'answer');
      return {
        answers: {
          [key]: { type: 'choice', choice: key === 'difficulty' ? 'routine' : 'accept', confidence: 1 },
        },
        usage: { inputTokens: 4, outputTokens: 2, cost: 0.001 },
      };
    },
  });
  const model = new MockLanguageModelV3({
    async doGenerate({ prompt }) {
      const read = prompt.at(-1).role !== 'tool';
      return {
        content: read
          ? [{ type: 'tool-call', toolCallId: 'c', toolName: 'stock', input: '{"sku":"red"}' }]
          : [{ type: 'text', text: '12' }],
        finishReason: { unified: read ? 'tool-calls' : 'stop', raw: undefined },
        usage: {
          inputTokens: { total: 5, noCache: 5, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 2, text: 2, reasoning: 0 },
        },
        providerMetadata: { openrouter: { usage: { cost: 0.002 } } },
        warnings: [],
      };
    },
  });
  let state;
  const assistant = createAgent({
    storage: {
      conversations: {
        async load() {
          return state;
        },
        async save(key, next) {
          state = next;
        },
      },
    },
    provider: { models: { routine: model, reasoning: model, advanced: model }, jev },
    tools,
  });
  const { text: reply, usage } = await assistant.run('stock?', { scope: ['local'] });
  assert.equal(reply, '12');
  assert.deepEqual(checks, ['difficulty', 'action', 'answer']);
  assert.equal(usage.totalTokens, 32);
  assert.ok(Math.abs(usage.cost - 0.007) < 1e-10);
  assert.equal(JSON.parse(state).state.history.observations[0].tools[0].result.count, 12);
  assert.deepEqual(JSON.parse(state).state.recent, ['stock?', '12']);
});

test('the documented offline demo exercises the real loop without network access', async () => {
  const { execFileSync } = await import('node:child_process');
  const output = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    globalThis.fetch=async()=>{process.exitCode=1;throw Error('Network call in demo')};
    await import('./examples/typescript/offline.mjs');
  `,
    ],
    { cwd: new URL('../../../../', import.meta.url), encoding: 'utf8' },
  );
  assert.match(output, /Inventory reads: red/);
  assert.match(output, /Writes before confirmation: 0/);
  assert.match(output, /429 before classification/);
});

test('the documented restart example restores an offline conversation', async () => {
  const { readFile } = await import('node:fs/promises');
  const { execFileSync } = await import('node:child_process');
  const docs = await readFile(new URL('../../../../docs/typescript/conversations.md', import.meta.url), 'utf8');
  const source = Array.from(docs.matchAll(/^```js\r?\n([\s\S]*?)^```/gm), match => match[1]).find(block =>
    block.includes('./examples/typescript/file-threads.mjs'),
  );
  assert.ok(source, 'Document the restart example with file-backed conversations');
  const result = execFileSync(process.execPath, ['--input-type=module', '-e', source], {
    cwd: new URL('../../../../', import.meta.url),
    encoding: 'utf8',
  });
  assert.equal(result.trim(), 'completed true');
});
