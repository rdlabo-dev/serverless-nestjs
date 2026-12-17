import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgent, memoryThreadStore, tool } from '@agent-inside/core';
import { createAgent as createAiSdkAgent } from '@agent-inside/core/ai-sdk';
import { createAgentClient, createReplyDecoder } from '@agent-inside/core/client';
import { defineProvider } from '@agent-inside/core/provider';
import { z } from 'zod';

function streamingLanguageModel(chunks, { onGenerate, onStream } = {}) {
  return {
    specificationVersion: 'v3',
    provider: 'test',
    modelId: 'stream-model',
    supportedUrls: {},
    async doGenerate(options) {
      onGenerate?.(options);
      return {
        content: [{ type: 'text', text: chunks.join('') }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 5, noCache: 5, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 5, text: 5, reasoning: 0 },
        },
        warnings: [],
      };
    },
    async doStream(options) {
      onStream?.(options);
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue({ type: 'text-start', id: 't1' });
          for (const delta of chunks) {
            controller.enqueue({ type: 'text-delta', id: 't1', delta });
          }
          controller.enqueue({ type: 'text-end', id: 't1' });
          controller.enqueue({
            type: 'finish',
            finishReason: { unified: 'stop', raw: 'stop' },
            usage: {
              inputTokens: { total: 5, noCache: 5, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 5, text: 5, reasoning: 0 },
            },
          });
          controller.close();
        },
      });
      return { stream };
    },
  };
}

test('direct provider review: "writes" runs plain answers and reads in 1 call but still reviews writes', async () => {
  let decisions = 0;
  let generations = 0;
  let executed = 0;

  const model = defineProvider({
    models: 'fast-model',
    capabilities: { 'fast-model': { tools: true, maxOutputTokens: true } },
    async decide({ questions }) {
      decisions++;
      const answers = {};
      for (const [key, q] of Object.entries(questions)) {
        const choice = 'accept' in q.criteria ? 'accept' : 'routine' in q.criteria ? 'routine' : Object.keys(q.criteria)[0];
        answers[key] = { type: 'choice', choice, confidence: 1 };
      }
      return { tokens: 1, answers };
    },
    async generate(query) {
      generations++;
      const hasRead = query.tools.some((t) => t.name === 'lookup');
      const hasWrite = query.tools.some((t) => t.name === 'update');
      const hasEvidence = JSON.stringify(query.input).includes('price');
      if (hasWrite && JSON.stringify(query.input).includes('WRITE')) {
        return {
          status: 'calls',
          tokens: 10,
          calls: [{ id: 'w1', name: 'update', args: { target: 'item-1' } }],
        };
      }
      if (hasRead && !hasEvidence && JSON.stringify(query.input).includes('READ')) {
        return {
          status: 'calls',
          tokens: 10,
          calls: [{ id: 'r1', name: 'lookup', args: { id: '1' } }],
        };
      }
      query.onDelta?.('Hello ');
      query.onDelta?.('world');
      return {
        status: 'calls',
        tokens: 10,
        calls: [{ id: 'a1', name: 'answer_question', args: { message: 'Hello world' } }],
      };
    },
  });

  const agent = createAgent({
    model,
    review: 'writes',
    tools: {
      lookup: tool({
        kind: 'read',
        description: 'Read item',
        inputSchema: z.object({ id: z.string() }),
        async execute({ id }) {
          return { id, price: 100 };
        },
      }),
      update: tool({
        kind: 'action',
        approval: 'not_required',
        description: 'Update item',
        inputSchema: z.object({ target: z.string() }),
        async execute({ target }) {
          executed++;
          return { updated: target };
        },
        reply: (r) => `Updated ${r.updated}`,
      }),
    },
  });

  // 1. Plain answer: 0 decision calls, 1 generation call.
  const plain = await agent.run('Hi');
  assert.equal(plain.finishReason, 'completed');
  assert.equal(plain.text, 'Hello world');
  assert.equal(decisions, 0);
  assert.equal(generations, 1);

  // 2. Read + answer: 0 decision calls, 2 generation calls (read + answer).
  decisions = 0;
  generations = 0;
  const readTurn = await agent.run('READ item 1');
  assert.equal(readTurn.finishReason, 'completed');
  assert.equal(decisions, 0);
  assert.equal(generations, 2);

  // 3. Write action: 1 review decision call on the write proposal.
  decisions = 0;
  generations = 0;
  const writeTurn = await agent.run('WRITE item 1');
  assert.equal(writeTurn.finishReason, 'completed');
  assert.equal(executed, 1);
  assert.equal(decisions, 1);
});

test('direct provider review: "off" skips LLM review while preserving human approval interrupts', async () => {
  let decisions = 0;
  let executed = 0;
  const store = memoryThreadStore();
  const lockedStore = {
    load: (k) => store.load(k),
    save: (k, v) => store.save(k, v),
    withLock: (_k, fn) => fn(),
  };

  const model = defineProvider({
    models: 'fast-model',
    capabilities: { 'fast-model': { tools: true, maxOutputTokens: true } },
    async decide() {
      decisions++;
      throw new Error('decide must not be called when review is off');
    },
    async generate() {
      return {
        status: 'calls',
        tokens: 10,
        calls: [{ id: 'w1', name: 'update', args: { target: 'item-2' } }],
      };
    },
  });

  const agent = createAgent({
    model,
    review: 'off',
    tools: {
      update: tool({
        kind: 'action',
        approval: 'required',
        description: 'Update item',
        inputSchema: z.object({ target: z.string() }),
        preview: async ({ target }) => ({
          summary: `Update ${target}`,
          revision: 'v1',
          changes: { target: { before: 'item-1', after: target } },
        }),
        execute: async ({ target }) => {
          executed++;
          return { updated: target };
        },
        reply: (r) => `Done ${r.updated}`,
      }),
    },
    storage: { conversations: lockedStore },
    execution: { interrupts: true, version: 'v1' },
  });

  const first = await agent.run('Change item-2', { scope: ['user:1'] });
  assert.equal(first.finishReason, 'interrupted', JSON.stringify(first));
  assert.equal(decisions, 0);
  assert.equal(executed, 0);

  const approved = await agent
    .resumeThread(first.threadId, { scope: ['user:1'] })
    .resume({ interruptId: first.interrupt.interruptId, approved: true });
  assert.equal(approved.finishReason, 'completed');
  assert.equal(executed, 1);
  assert.equal(decisions, 0);
});

test('direct provider streams delta events over SSE and AgentClient decodes onDelta', async () => {
  const model = defineProvider({
    models: 'fast-model',
    capabilities: { 'fast-model': { tools: true, maxOutputTokens: true } },
    async decide({ questions }) {
      const answers = {};
      for (const [key, q] of Object.entries(questions)) {
        const choice = 'accept' in q.criteria ? 'accept' : 'routine' in q.criteria ? 'routine' : Object.keys(q.criteria)[0];
        answers[key] = { type: 'choice', choice, confidence: 1 };
      }
      return { tokens: 1, answers };
    },
    async generate(query) {
      query.onDelta?.('Chunk 1 ');
      query.onDelta?.('Chunk 2');
      return {
        status: 'calls',
        tokens: 10,
        calls: [{ id: 'a1', name: 'answer_question', args: { message: 'Chunk 1 Chunk 2' } }],
      };
    },
  });

  // Under review: 'writes', deltas stream live.
  const fastAgent = createAgent({ model, review: 'writes' });
  const received = [];
  const client = createAgentClient({
    endpoint: 'http://localhost/agent',
    fetch: async (_url, init) => {
      const body = JSON.parse(init.body);
      return fastAgent.runStreamed(body.message).toResponse();
    },
  });
  const reply = await client.send('Stream please', { onDelta: (text) => received.push(text) });
  assert.deepEqual(received, ['Chunk 1 ', 'Chunk 2']);
  assert.equal(reply.data.text, 'Chunk 1 Chunk 2');

  // Under review: 'all' (default), unreviewed deltas are never emitted.
  const strictAgent = createAgent({ model });
  const strictDeltas = [];
  const strictClient = createAgentClient({
    endpoint: 'http://localhost/agent',
    fetch: async (_url, init) => {
      const body = JSON.parse(init.body);
      return strictAgent.runStreamed(body.message).toResponse();
    },
  });
  const strictReply = await strictClient.send('Strict please', { onDelta: (text) => strictDeltas.push(text) });
  assert.deepEqual(strictDeltas, []);
  assert.equal(strictReply.data.text, 'Chunk 1 Chunk 2');
});

test('AI SDK provider uses streamText and emits SSE delta events under review: "writes"', async () => {
  let streamCalls = 0;
  let generateCalls = 0;
  let decideCalls = 0;

  const model = streamingLanguageModel(['Hello ', 'from ', 'AI SDK'], {
    onGenerate: () => generateCalls++,
    onStream: () => streamCalls++,
  });
  const provider = {
    models: { routine: model, reasoning: model, advanced: model },
    async jev({ questions }) {
      decideCalls++;
      const answers = {};
      for (const [key, q] of Object.entries(questions)) {
        const choice = 'accept' in q.criteria ? 'accept' : 'routine' in q.criteria ? 'routine' : Object.keys(q.criteria)[0];
        answers[key] = { type: 'choice', choice, confidence: 1 };
      }
      return { tokens: 1, answers };
    },
  };

  const agent = createAiSdkAgent({ provider, review: 'writes' });
  const deltas = [];
  const client = createAgentClient({
    endpoint: 'http://localhost/ai-sdk',
    fetch: async (_url, init) => {
      const body = JSON.parse(init.body);
      return agent.runStreamed(body.message).toResponse();
    },
  });

  const result = await client.send('Say hello', { onDelta: (text) => deltas.push(text) });
  assert.deepEqual(deltas, ['Hello ', 'from ', 'AI SDK']);
  assert.equal(result.data.text, 'Hello from AI SDK');
  assert.equal(streamCalls, 1);
  assert.equal(generateCalls, 0);
  assert.equal(decideCalls, 0);
});

test('createReplyDecoder rejects malformed delta payloads and createAgent rejects invalid review modes', async () => {
  const decoder = createReplyDecoder({ onDelta: () => {} });
  assert.throws(() => {
    decoder.feed('event: delta\ndata: {"wrong":1}\n\n');
  }, /Agent request failed/);

  const model = defineProvider({
    models: 'm',
    capabilities: { m: { tools: true, maxOutputTokens: true } },
    async decide() {
      return { tokens: 1, answers: {} };
    },
    async generate() {
      return { status: 'unavailable', tokens: 0 };
    },
  });
  assert.throws(() => createAgent({ model, review: 'invalid' }), TypeError);
});
