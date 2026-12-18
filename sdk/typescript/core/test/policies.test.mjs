import { bindOperation } from '../dist/tools/define.js';
import { tool as sdkTool } from 'ai';
import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { createAgent } from './runtime-fixture.mjs';
import { tool } from '@agent-inside/core';
import { createModelAssistant } from '../dist/providers/ai-sdk/model-session.js';
import { runTurn } from '../dist/loop/turn.js';
import { createStructuredAgent } from '../dist/agent/response.js';
import { handleAssistant } from '../dist/agent/response.js';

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
    assert.throws(() => createModelAssistant({ infer: unexpected, ...options }), TypeError);
});

test('request admission cannot silently disappear on a non-custom request', () => {
  for (const policies of [{}, undefined]) {
    assert.throws(() => createAgent({ provider, policies }), /policies/);
    assert.throws(() => createStructuredAgent({ provider: structured, policies }), /policies/);
    assert.throws(() => createModelAssistant({ infer: unexpected, policies }), /policies/);
  }
  for (const key of ['guard', 'onToolError', 'presentation', 'sharedData', 'readInstructions']) {
    const policy = { [key]: unexpected };
    assert.throws(() => createAgent({ provider, ...policy }), new RegExp(key));
    assert.throws(() => createStructuredAgent({ provider: structured, ...policy }), new RegExp(key));
    assert.throws(() => createModelAssistant({ infer: unexpected, ...policy }), new RegExp(key));
  }
  const allow = async () => false;
  assert.throws(() => createAgent({ provider, allow }), /schema/);
  assert.throws(() => createStructuredAgent({ provider: structured, allow }), /schema/);
  assert.throws(() => createModelAssistant({ infer: unexpected, allow }), /schema/);
});

test('reservation adapters need the cap used by their entry point', () => {
  const reserve = async () => ({ reply: new Response(null, { status: 429 }) });
  for (const budget of [{ reserve }, { reserve, maxOutputTokens: 512 }, { maxTurnTokens: 100, reserve: true }])
    assert.throws(() => createAgent({ provider, budget, limits: { maxTokens: 10 } }), /reserve|maxTurnTokens/);
  assert.throws(
    () => createStructuredAgent({ provider: structured, budget: { reserve, maxTurnTokens: 100 } }),
    /maxOutputTokens/,
  );
  assert.throws(
    () => createAgent({ provider, budget: { reserve, maxTurnTokens: Infinity }, limits: { maxTokens: 10 } }),
    /maxTurnTokens/,
  );
});

test('invalid grants fail before routing, valid denials preserve the response', async () => {
  for (const result of [undefined, null, {}, { settle: true }]) {
    const reserve = async () => result;
    await assert.rejects(createAgent({ provider, budget: { reserve, maxTurnTokens: 100 } }).run('hi'), /settle/);
    await assert.rejects(
      createStructuredAgent({ provider: structured, budget: { reserve, maxOutputTokens: 100 } }).run('hi'),
      /settle/,
    );
  }
  const reply = new Response(null, { status: 429 });
  async function reserve(tokens) {
    assert.equal(tokens, 10);
    return { reply };
  }
  const agent = createAgent({ provider, budget: { reserve, maxTurnTokens: 100 }, limits: { maxTokens: 10 } });
  const turn = await agent.run('hi');
  assert.equal(turn.toResponse().status, reply.status);
  assert.equal(turn.finishReason, 'budget_exceeded');
});

for (const mode of ['named', 'portable']) {
  test(mode + ' session tools run reads and enforce action approval', async () => {
    let reads = 0,
      approvals = 0,
      writes = 0;
    const stock = {
      kind: 'read',
      description: 'Stock',
      inputSchema: raw.inputSchema,
      execute: () => ++reads,
    };
    const reserve = {
      ...raw,
      approval: 'required',
      preview() {
        approvals++;
        return { revision: '1', summary: 'Reserve', changes: {} };
      },
      execute: () => ++writes,
    };
    const tools =
      mode === 'named'
        ? [bindOperation({ ...stock, name: 'stock' }), bindOperation({ ...reserve, name: 'reserve' })]
        : { stock: tool(stock), reserve: tool(reserve) };
    async function infer({ step }) {
      return step < 2
        ? { status: 'calls', tokens: 1, calls: [{ name: ['stock', 'reserve'][step], args: {} }] }
        : { status: 'answer', tokens: 1, answer: 'done' };
    }
    await createModelAssistant({ tools, infer }).open().send('reserve');
    assert.deepEqual({ reads, approvals, writes }, { reads: 1, approvals: 1, writes: 0 });
  });
}

test('only explicit admission allows an HTTP request to prepare a turn', async () => {
  for (const allowed of [false, 'false', undefined, true]) {
    let prepared = 0;
    const res = await handleAssistant(new Request('https://app.test/', { method: 'POST', body: '{}' }), {
      schema: z.object({}),
      provider: structured,
      allow: async () => allowed,
      async configure() {
        prepared++;
        return new Response(null, { status: 204 });
      },
    });
    assert.equal(res.status, allowed === true ? 204 : 429);
    assert.equal(prepared, Number(allowed === true));
  }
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
    const agent = managed
      ? createAgent({ provider, budget: { reserve, maxTurnTokens: 100 } })
      : createStructuredAgent({ provider: structured, budget: { reserve, maxOutputTokens: 100 } });
    await assert.rejects(agent.run('hi'), error => (managed ? error.cause : error)?.message === 'Invalid turn grant');
    assert.equal(settlements, 1);
  }
});

test('approval metadata cannot be discarded by a dynamic step or an SDK wrapper', async () => {
  await assert.rejects(
    runTurn({ maxSteps: 1, query: () => ({ tools: [{ name: 'reserve', ...raw }] }), infer: unexpected }),
    /tool/i,
  );
  let writes = 0;
  for (const needsApproval of [true, false, undefined]) {
    const sdk = sdkTool({ inputSchema: raw.inputSchema, needsApproval, execute: () => ++writes });
    for (const reserve of [sdk, { tool: sdk }]) {
      assert.throws(() => createModelAssistant({ infer: unexpected, tools: { reserve } }), TypeError);
      assert.equal(writes, 0);
    }
  }
});
