import assert from 'node:assert/strict';
import test from 'node:test';
import { MockLanguageModelV3 } from 'ai/test';
import { z } from 'zod';
import { createAgent, tool } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';

test('Node: the public AI SDK agent reviews reads and answers and restores only retained evidence', async () => {
  const { openRouterJev } = await import('@agent-inside/core/openrouter');
  const tools = {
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
  };
  const prompts = [];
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
      prompts.push(prompt);
      const read = prompts.length === 1;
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
    model: aiSdk({ models: { routine: model, reasoning: model, advanced: model }, jev }),
    tools,
  }).threads({
    conversations: {
      async load() {
        return state;
      },
      async save(key, next) {
        state = next;
      },
    },
  });
  const scope = ['local'];
  const { text: reply, usage, threadId } = await assistant.run('stock?', { scope });
  const output = prompts[1].at(-1).content[0];
  assert.equal(output.toolCallId, 'c');
  assert.equal(output.output.value.count, 12);
  assert.deepEqual(
    usage.calls.filter(call => call.stage === 'generate').map(call => call.tokens),
    [7, 7],
  );
  assert.equal(reply, '12');
  assert.deepEqual(checks, ['difficulty', 'action', 'answer']);
  assert.equal(usage.totalTokens, 32);
  assert.ok(Math.abs(usage.cost - 0.007) < 1e-10);
  assert.equal(JSON.parse(state).state.history.observations[0].tools[0].result.count, 12);
  assert.deepEqual(JSON.parse(state).state.recent, ['stock?', '12']);
  assert.equal(JSON.parse(state).state.history.observations[0].references[0].value, 42);
  const next = await assistant.resumeThread(threadId, { scope }).run('repeat');
  assert.equal(next.text, '12');
  assert.doesNotMatch(JSON.stringify(prompts[2]), /internalId|references/);
  assert.match(JSON.stringify(prompts[2]), /stock/);
  assert.deepEqual(checks, ['difficulty', 'action', 'answer', 'difficulty', 'answer']);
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
