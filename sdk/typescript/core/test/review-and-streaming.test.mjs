import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { MockLanguageModelV3 } from 'ai/test';
import { createAgent, tool } from '@agent-inside/core';
import { createAgent as createAiSdkAgent } from './runtime-fixture.mjs';
import { defineProvider } from '@agent-inside/core/provider';
import { createAgentClient } from '@agent-inside/core/client';
import { createStructuredAgent } from '../dist/agent/response.js';
import { defineTerminalTool } from '../dist/tools/terminal.js';
import { decisions } from '../dist/loop/decisions.js';
import { lockedStore } from './action-fixture.mjs';

function pickChoice(question, prefer) {
  const choices = Object.keys(question.criteria ?? {});
  if (prefer && choices.includes(prefer)) return prefer;
  return choices.includes('accept')
    ? 'accept'
    : choices.includes('routine')
      ? 'routine'
      : choices.includes('other')
        ? 'other'
        : choices[0];
}

function makeDirectProvider({ onDecide, onGenerate, prefer }) {
  return defineProvider({
    models: 'test-model',
    capabilities: { 'test-model': { tools: true, maxOutputTokens: true } },
    decide: async input => {
      onDecide?.(input);
      const answers = {};
      for (const [key, q] of Object.entries(input.questions)) {
        answers[key] = { type: 'choice', choice: pickChoice(q, prefer), confidence: 1 };
      }
      return { answers, tokens: 1, inputTokens: 1, outputTokens: 0 };
    },
    generate: onGenerate,
  });
}

test('invalid review mode throws TypeError on construction', () => {
  const model = makeDirectProvider({
    onGenerate: async () => ({ status: 'calls', calls: [], tokens: 1 }),
  });
  const sdk = new MockLanguageModelV3();
  const invalid = /review must be 'all', 'writes', or 'off'/;
  assert.throws(() => createAgent({ model, review: 'never' }), invalid);
  assert.throws(
    () =>
      createAiSdkAgent({
        models: { routine: sdk, reasoning: sdk, advanced: sdk },
        jev: async () => undefined,
        review: null,
      }),
    invalid,
  );
  assert.throws(() => createStructuredAgent({ provider: model, review: 'never' }), invalid);
  const options = Object.create({
    get review() {
      return false;
    },
  });
  assert.throws(() => createStructuredAgent(Object.assign(options, { provider: model })), invalid);
});

test('review modes select reads, answers and writes independently', async () => {
  const readStock = tool({
    kind: 'read',
    description: 'Read stock price',
    inputSchema: z.strictObject({ sku: z.string() }),
    execute: async ({ sku }) => ({ sku, price: 1500 }),
  });
  let writes = 0;
  const book = tool({
    kind: 'action',
    description: 'Confirm booking',
    inputSchema: z.strictObject({ sku: z.string() }),
    approval: 'not_required',
    execute: async ({ sku }) => {
      writes++;
      return { booked: sku };
    },
  });

  async function runDirect(review, callTool, reject = false) {
    const decisionStages = [];
    let called = false;
    const model = makeDirectProvider({
      prefer: reject ? 'retry' : callTool,
      onDecide: input => {
        if ('review' in input.questions) decisionStages.push('review');
        else decisionStages.push('classify');
      },
      onGenerate: async () => {
        if (!called) {
          called = true;
          return {
            status: 'calls',
            calls: [{ name: callTool, args: { sku: 'red' }, id: 'c1' }],
            tokens: 2,
          };
        }
        return {
          status: 'calls',
          calls: [{ name: 'answer_question', args: { message: 'Done.' }, id: 'c2' }],
          tokens: 2,
        };
      },
    });
    const agent = createAgent({ model, review, tools: { readStock, book } });
    const result = await agent.run('Check or book red');
    if (!reject) assert.equal(result.finishReason, 'completed');
    return decisionStages;
  }

  const allRead = await runDirect('all', 'readStock');
  assert.deepEqual(await runDirect(undefined, 'readStock'), allRead);
  assert.ok(allRead.filter(s => s === 'review').length >= 2, 'review: all reviews reads and answers');

  const writesRead = await runDirect('writes', 'readStock');
  assert.equal(writesRead.filter(s => s === 'review').length, 0, 'review: writes skips review for reads and answers');

  const writesAction = await runDirect('writes', 'book');
  assert.equal(writesAction.filter(s => s === 'review').length, 1, 'review: writes reviews action proposals');

  assert.equal(writes, 1);
  const rejected = await runDirect('writes', 'book', true);
  assert.ok(rejected.includes('review'));
  assert.equal(writes, 1, 'a rejected action cannot run');
  const offAction = await runDirect('off', 'book');
  assert.equal(writes, 2);
  assert.equal(offAction.filter(s => s === 'review').length, 0, 'review: off skips all proposal reviews');
});

test('review: off preserves explicit classification and constraint routing', async () => {
  const models = { routine: 's', reasoning: 'm', advanced: 'l' };
  let classifyCalls = 0;
  let reviewCalls = 0;
  const answer = defineTerminalTool('answer', 'Answer', z.strictObject({ message: z.string() }), ({ message }) => ({
    message,
  }));
  const agent = createStructuredAgent({
    models,
    review: 'off',
    provider: {
      jev: async ({ questions }) => {
        if ('review' in questions) {
          reviewCalls++;
          return { tokens: 1, answers: { review: { type: 'choice', choice: 'accept', confidence: 1 } } };
        }
        classifyCalls++;
        return {
          tokens: 1,
          answers: {
            difficulty: { type: 'choice', choice: 'routine', confidence: 1 },
            constraint: { type: 'choice', choice: 'closed', confidence: 1 },
          },
        };
      },
      transport: async () => assert.fail('Constraint reply should short-circuit before generation'),
    },
    constraints: {
      closed: { description: 'Store is closed', reply: { message: 'We are closed today.' } },
    },
    tools: [answer],
  });
  const result = await agent.ask('Can I book right now?');
  assert.equal(classifyCalls, 1);
  assert.equal(reviewCalls, 0);
  assert.deepEqual(result.reply, { message: 'We are closed today.' });
});

test('review: off skips reviewer during history compaction', async () => {
  let reviewCalls = 0;
  const driver = decisions('next', {
    review: 'off',
    jev: async () => {
      reviewCalls++;
      return { tokens: 1, answers: { review: { type: 'choice', choice: 'accept', confidence: 1 } } };
    },
  });
  const memory = {
    batch: { through: 't1', turns: ['User asked about stock and got 12 bottles.'] },
  };
  const checkpoint = await driver.checkpoint(memory, undefined, async () => 'Stock was 12 bottles.');
  assert.equal(reviewCalls, 0);
  assert.equal(checkpoint?.through, 't1');
  assert.equal(checkpoint?.summary, 'Stock was 12 bottles.');
});

test('AI SDK path respects review: writes (skips read/answer review, reviews writes)', async () => {
  let reviewCalls = 0;
  let step = 0;
  const model = new MockLanguageModelV3({
    doGenerate: async () => {
      step++;
      return {
        content:
          step === 1
            ? [{ type: 'tool-call', toolCallId: 'c1', toolName: 'book', input: '{"sku":"red"}' }]
            : [{ type: 'text', text: 'Booked red.' }],
        finishReason: { unified: step === 1 ? 'tool-calls' : 'stop', raw: undefined },
        usage: {
          inputTokens: { total: 5, noCache: 5, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 3, text: 3, reasoning: 0 },
        },
        warnings: [],
      };
    },
  });
  const book = tool({
    kind: 'action',
    description: 'Book item',
    inputSchema: z.strictObject({ sku: z.string() }),
    approval: 'not_required',
    execute: async ({ sku }) => ({ booked: sku }),
  });
  const agent = createAiSdkAgent({
    review: 'writes',
    models: { routine: model, reasoning: model, advanced: model },
    jev: async ({ questions }) => {
      if ('review' in questions) reviewCalls++;
      const answers = {};
      for (const [key, q] of Object.entries(questions)) {
        answers[key] = { type: 'choice', choice: pickChoice(q), confidence: 1 };
      }
      return { answers, tokens: 1, inputTokens: 1, outputTokens: 0 };
    },
    tools: { book },
  });
  const result = await agent.run('Book red');
  assert.equal(result.finishReason, 'completed', JSON.stringify(result));
  assert.equal(reviewCalls, 1, 'only the write proposal is reviewed, not the final text answer');
});

test('streaming publishes one reply after success and no draft on generation failure', async () => {
  for (const review of ['all', 'writes', 'off']) {
    for (const success of [true, false]) {
      const model = makeDirectProvider({
        onGenerate: async () =>
          success
            ? {
                status: 'calls',
                calls: [{ name: 'answer_question', args: { message: 'Stock is 12.' }, id: 'c1' }],
                tokens: 2,
              }
            : { status: 'unavailable', tokens: 1 },
      });
      const response = await createAgent({ model, review }).runStreamed('How many?').toResponse();
      const body = await response.text();
      assert.equal(body.includes('event: delta'), false);
      assert.equal(body.split('Stock is 12.').length - 1, success ? 1 : 0);
      assert.ok(body.includes(success ? 'event: reply' : 'event: error'));
    }
  }
});

for (const review of ['writes', 'off'])
  test(review + ' still requires human approval', async () => {
    let writes = 0;
    const book = tool({
      kind: 'action',
      description: 'Book table',
      inputSchema: z.strictObject({ guests: z.number().int() }),
      approval: 'required',
      preview: ({ guests }) => ({
        revision: 'v1',
        summary: `Book for ${guests}`,
        changes: { guests: { after: guests } },
      }),
      execute: async () => {
        writes++;
        return { ok: true };
      },
    });
    const pendingModel = makeDirectProvider({
      onGenerate: async () => ({
        status: 'calls',
        calls: [{ name: 'book', args: { guests: 4 }, id: 'c1' }],
        tokens: 2,
      }),
    });
    const pendingAgent = createAgent({
      model: pendingModel,
      review,
      storage: { conversations: lockedStore() },
      execution: { interrupts: true, version: '1', ttlMs: 60_000 },
      tools: { book },
    });
    const pendingClient = createAgentClient({
      endpoint: 'https://example.test/chat',
      fetch: async () => pendingAgent.runStreamed('Book for 4', { scope: ['tenant-1'] }).toResponse(),
    });
    const pendingReply = await pendingClient.send('Book for 4');
    assert.equal(writes, 0);
    assert.equal(pendingReply.finishReason, 'interrupted');
    assert.ok(pendingReply.interrupt);
  });
