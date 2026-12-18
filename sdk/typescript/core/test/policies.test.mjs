import { offlineProvider } from '../../../../examples/typescript/support/local-provider.mjs';
import { tool as sdkTool } from 'ai';
import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { createAgent, messageHistory, monthlyBudget, reservedTokens, tool } from '@agent-inside/core';
import { runtime } from '../dist/wasm.js';
import { runTurn } from '../dist/loop/turn.js';

const models = { routine: 'small', reasoning: 'medium', advanced: 'large' };
async function unexpected() {
  return assert.fail('Unexpected model call');
}
const provider = { models, jev: unexpected };
const structured = { ...provider, transport: unexpected };
const raw = {
  description: 'Reserve',
  inputSchema: z.object({}),
  kind: 'action',
  approval: 'required',
  preview: () => ({ revision: '1', summary: 'Reserve', changes: {} }),
  execute: unexpected,
};

test('model sessions reject unbound action policies in every catalog shape', () => {
  for (const options of [
    { tools: { reserve: raw } },
    { tools: { reserve: { tool: raw } } },
    { sdkTools: { reserve: raw } },
    { tools: [{ ...raw, name: 'reserve', parameters: {} }] },
    { tools: { reserve: { tool: tool(raw) } } },
    {
      tools: {
        reserve: { tool: { inputSchema: raw.inputSchema, execute: unexpected }, needsApproval: true },
      },
    },
  ])
    assert.throws(() => createAgent({ model: aiSdk(provider), ...options }), TypeError);
});

test('request admission cannot silently disappear on a non-custom request', () => {
  for (const policies of [{}, undefined]) {
    assert.throws(() => createAgent({ model: aiSdk(provider), policies }), /policies/);
    assert.throws(() => createAgent({ model: structured, policies }), /policies/);
  }
  for (const key of ['guard', 'onToolError', 'presentation', 'sharedData', 'readInstructions', 'unknownSetting']) {
    const policy = { [key]: unexpected };
    assert.throws(() => createAgent({ model: aiSdk(provider), ...policy }), new RegExp(key));
    assert.throws(() => createAgent({ model: structured, ...policy }), new RegExp(key));
  }
  const allow = async () => false;
  assert.throws(() => createAgent({ model: aiSdk(provider), allow }), /allow/);
  assert.throws(() => createAgent({ model: structured, allow }), /allow/);
});

test('monthly reservations require the full turn allowance even on a short request', async () => {
  for (const model of [aiSdk(provider), structured]) {
    const budget = monthlyBudget({ monthlyTokens: 50000, usedTokens: 40000, maxTurnTokens: 12000 });
    const result = await createAgent({ model }).run('hi', { budget, limits: { maxSteps: 1 } });
    assert.equal(result.finishReason, 'budget_exceeded');
    assert.deepEqual((await budget.snapshot()).holds, {});
  }
});

test('AI SDK reservations exclude messages already covered by a summary', async () => {
  const agent = createAgent({ model: aiSdk(provider) });
  const holds = [];
  const budget = {
    maxOutputTokens: 512,
    async reserve(tokens) {
      holds.push(tokens);
      return { reply: new Response(null, { status: 429 }) };
    },
  };
  for (const covered of [2, 102]) {
    const rows = Array.from({ length: covered + 6 }, (_, i) => ({
      id: String(i),
      role: i % 2 ? 'assistant' : 'user',
      content: i < covered ? 'x'.repeat(500) : 'same',
    }));
    const { conversations, threadId } = messageHistory(rows, { through: String(covered - 1), summary: 'same' });
    await agent.threads({ conversations }).run('hello', { threadId, scope: ['shop'], budget });
  }
  assert.equal(holds.length, 2);
  assert.equal(holds[1], holds[0]);
});

test('both model paths accept fixed and estimated reservations before inference', async () => {
  for (const model of [aiSdk(provider), structured]) {
    const agent = createAgent({ model });
    for (const caps of [{ maxTurnTokens: 100 }, { maxOutputTokens: 512 }]) {
      const holds = [];
      const budget = reservedTokens({
        ...caps,
        scope: 'shop',
        period: () => 'month',
        limitTokens: 100000,
        store: {
          async reserve(scope, period, tokens) {
            holds.push(tokens);
            return { status: 'limit' };
          },
          settle: unexpected,
        },
      });
      const denied = await agent.run('hi', { budget });
      assert.equal(denied.finishReason, 'budget_exceeded');
      assert.equal(holds.length, 1);
      if ('maxTurnTokens' in caps) assert.equal(holds[0], 100);
      else assert.ok(holds[0] > 512);
      await agent.run('hi', { budget, limits: { maxTokens: 10 } });
      assert.equal(holds[1], 10);
    }
    for (const budget of [
      { reserve: unexpected },
      { reserve: unexpected, maxTurnTokens: Infinity },
      { reserve: unexpected, maxOutputTokens: 0 },
      { reserve: unexpected, maxOutputTokens: 10, maxTurnTokens: 100 },
      { maxTurnTokens: 100, reserve: true },
    ])
      await assert.rejects(agent.run('hi', { budget }), /reserve|maxTurnTokens|maxOutputTokens/);
  }
});

test('invalid grants fail before routing, valid denials preserve the response', async () => {
  for (const result of [undefined, null, {}, { settle: true }]) {
    const reserve = async () => result;
    await assert.rejects(
      createAgent({ model: aiSdk(provider) }).run('hi', { budget: { reserve, maxTurnTokens: 100 } }),
      /settle/,
    );
    await assert.rejects(
      createAgent({ model: structured }).run('hi', { budget: { reserve, maxOutputTokens: 100 } }),
      /settle/,
    );
  }
  const reply = new Response(null, { status: 429 });
  async function reserve(tokens) {
    assert.equal(tokens, 10);
    return { reply };
  }
  const agent = createAgent({ model: aiSdk(provider) });
  const turn = await agent.run('hi', { budget: { reserve, maxTurnTokens: 100 }, limits: { maxTokens: 10 } });
  assert.equal(turn.toResponse().status, reply.status);
  assert.equal(turn.finishReason, 'budget_exceeded');
});

test('a reviewed read does not authorize the following action', async () => {
  const calls = [];
  const stock = tool({
    kind: 'read',
    description: 'Stock',
    inputSchema: raw.inputSchema,
    execute() {
      calls.push('read');
      return 1;
    },
  });
  const reserve = tool({
    ...raw,
    preview() {
      calls.push('preview');
      return raw.preview();
    },
    execute: () => calls.push('write'),
  });
  const steps = ['stock', 'reserve'];
  const model = offlineProvider('other', () => {
    const toolName = steps.shift();
    return toolName
      ? { type: 'tool-call', toolCallId: toolName, toolName, input: '{}' }
      : { type: 'text', text: 'Confirmation required.' };
  });
  const agent = createAgent({ model: aiSdk(model), tools: { stock, reserve } });
  const result = await agent.run('Check stock and reserve');
  assert.equal(result.finishReason, 'completed');
  assert.deepEqual(calls, ['read', 'preview']);
});

test('screen registration never ignores an obsolete authorization callback', () => {
  for (const allow of [false, () => false, async () => false])
    assert.throws(
      () => createAgent({ model: structured, tools: {}, request: z.object({ message: z.string() }), allow }),
      TypeError,
    );
});

test('managed and structured grants settle once even if the cap is invalid', async () => {
  for (const managed of [true, false]) {
    let settlements = 0;
    async function reserve() {
      return {
        grantedTokens: -1,
        async settle(usage) {
          assert.equal(usage.totalTokens, 0);
          settlements++;
        },
      };
    }
    const agent = createAgent({ model: managed ? aiSdk(provider) : structured });
    const budget = managed ? { reserve, maxTurnTokens: 100 } : { reserve, maxOutputTokens: 100 };
    await assert.rejects(agent.run('hi', { budget }), error => error.cause?.message === 'Invalid turn grant');
    assert.equal(settlements, 1);
  }
});

test('approval metadata cannot be discarded by a dynamic step or an SDK wrapper', async () => {
  await assert.rejects(
    runTurn({
      runtime: runtime(),
      review: unexpected,
      maxSteps: 1,
      query: () => ({ tools: [{ name: 'reserve', ...raw }] }),
      infer: unexpected,
    }),
    /tool/i,
  );
  let writes = 0;
  for (const needsApproval of [true, false, undefined]) {
    const sdk = sdkTool({ inputSchema: raw.inputSchema, needsApproval, execute: () => ++writes });
    for (const reserve of [sdk, { tool: sdk }]) {
      assert.throws(() => createAgent({ model: aiSdk(provider), tools: { reserve } }), TypeError);
      assert.equal(writes, 0);
    }
  }
});
