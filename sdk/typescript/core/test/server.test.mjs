import { lookup } from '../../../../examples/typescript/support/inventory.mjs';
import { handleAgent, handleInventory, inventoryAgent } from '../../../../examples/typescript/server.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { ToolKind, memoryBudgetStore } from '@agent-inside/core';
import { createAgent } from '@agent-inside/core/ai-sdk';
import { tool } from '@agent-inside/core';
import { handleAgent as handlePost } from '@agent-inside/core/http';
import { createAgentClient } from '@agent-inside/core/client';
import { localProvider } from '../../../../examples/typescript/support/local-provider.mjs';

const post = (body = { message: 'red' }) =>
  new Request('https://example.test/', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const session = (user, count, usedTokens = 0) => ({
  scope: ['venue', user],
  context: { inventory: { count: async () => count }, secret: 'do-not-publish' },
  budget: { limitTokens: 10000, usedTokens },
});
function server(options = {}) {
  const stock = tool(lookup);
  return createAgent({ provider: localProvider, tools: { stock }, ...options });
}

test('the HTTP adapter rejects invalid and cancelled requests before dispatch', async () => {
  const endpoint = 'https://example.test/chat';
  const run = () => assert.fail('Rejected input must not run the agent');
  const method = await handlePost(new Request(endpoint), run);
  assert.equal(method.status, 405);
  assert.equal(method.headers.get('Allow'), 'POST');
  assert.equal((await handlePost(new Request(endpoint, { method: 'POST', body: 'text' }), run)).status, 415);
  assert.equal((await handlePost(post({ message: '  ' }), run)).status, 400);
  const cancelled = new Request(post(), { signal: AbortSignal.abort() });
  assert.equal((await handlePost(cancelled, run)).status, 499);
});

test('the HTTP adapter passes ordered attachments and the request signal, never client-supplied options', async () => {
  const input = { content: [
    { type: 'text', text: 'Inspect' },
    { type: 'image', mediaType: 'image/png', data: new Uint8Array([1, 2]) },
  ] };
  let runs = 0;
  const client = createAgentClient({
    endpoint: 'https://example.test/chat',
    fetch(url, init) {
      const request = new Request(url, init);
      return handlePost(request, async (message, signal) => {
        runs++;
        assert.deepEqual(message, input);
        assert.equal(signal, request.signal);
        return { toResponse: () => new Response(null, { status: 403 }) };
      });
    },
  });
  await assert.rejects(client.send(input), { status: 403 });
  await assert.rejects(client.send(input, { context: { allowedTools: ['write'] } }), { status: 400 });
  assert.equal(runs, 1);
});

test('parallel requests isolate tools, storage and spending even when callbacks interleave', async () => {
  const rows = new Map();
  const conversations = {
    async load(key) {
      return rows.get(key);
    },
    async save(key, state) {
      rows.set(key, state);
    },
  };
  const assistant = server({ storage: { conversations, usage: memoryBudgetStore() } });
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  let started;
  const entered = new Promise((resolve) => {
    started = resolve;
  });
  const alice = session('alice', 12, 200);
  alice.context.inventory.count = async () => {
    started();
    await pending;
    return 12;
  };
  const first = handleAgent(assistant, post(), alice);
  await entered;
  const second = await handleAgent(assistant, post(), session('bob', 30, 500));
  release();
  const a = await first;
  const [aBody, bBody] = await Promise.all([a.json(), second.json()]);
  assert.equal(aBody.data.text, 'red: 12 bottles');
  assert.equal(bBody.data.text, 'red: 30 bottles');
  assert.equal(aBody.meta.budget.usedTokens, 217);
  assert.equal(bBody.meta.budget.usedTokens, 517);
  assert.notEqual(a.headers.get('X-Thread-Id'), second.headers.get('X-Thread-Id'));
  assert.equal(rows.size, 2);
  assert.doesNotMatch(JSON.stringify([...rows.values()]), /do-not-publish|alice|bob/);
  const again = await handleAgent(assistant, post(), {
    ...session('alice', 21),
    threadId: a.headers.get('X-Thread-Id'),
  });
  const next = await again.json();
  assert.equal(next.data.text, 'red: 21 bottles');
  assert.equal(next.meta.budget.usedTokens, 234);
});

test('an explicit organization allowance is shared across users without sharing conversation access', async () => {
  const assistant = server();
  const budget = { limitTokens: 17, accountId: 'venue' };
  const first = await handleAgent(assistant, post(), { ...session('a', 1), budget });
  assert.equal(first.status, 200);
  const denied = await handleAgent(assistant, post(), { ...session('b', 2), budget });
  assert.equal(denied.status, 429);
  assert.equal(denied.headers.has('X-Thread-Id'), false);
});

test('request data is host-only and cannot override fixed settings or use an unscoped fallback', async () => {
  const trusted = session('a', 1);
  const assistant = server();
  for (const key of ['scope', 'context', 'threadId', 'budget']) {
    const response = await handleAgent(assistant, post({ message: 'red', [key]: 'fake' }), trusted);
    assert.equal(response.status, 400);
    assert.equal(response.headers.has('X-Thread-Id'), false);
  }
  await assert.rejects(handleAgent(assistant, post(), { scope: [], context: {} }), /scope/);
  await assert.rejects(handleAgent(assistant, post(), { scope: ['a'], context: null }), /context/);
  await assert.rejects(handleAgent(assistant, post(), { ...trusted, state: {} }), /conversation/);
  assert.throws(() => server({ context: {} }), /context/);
  await assert.rejects(handleAgent(server({ budget: { limitTokens: 1 } }), post(), trusted), /budget/);
});

test('one shared account holds a pending turn across separate conversations', async () => {
  const assistant = server();
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  let started;
  const entered = new Promise((resolve) => {
    started = resolve;
  });
  const original = session('a', 12);
  original.budget = { limitTokens: 100 };
  original.context.inventory.count = async () => {
    started();
    await pending;
    return 12;
  };
  const first = handleAgent(assistant, post(), original);
  await entered;
  try {
    const other = { ...session('a', 21), budget: { limitTokens: 100 } };
    const second = await handleAgent(assistant, post(), other);
    assert.equal(second.status, 429);
  } finally {
    release();
  }
  assert.equal((await first).status, 200);
  const next = await handleAgent(assistant, post(), { ...session('a', 21), budget: { limitTokens: 100 } });
  assert.equal((await next.json()).meta.budget.usedTokens, 34);
});

test('a permission snapshot partitions history without splitting the billing account', async () => {
  const assistant = server();
  const user = session('alice', 12);
  const allowedTools = ['stock'];
  const first = handleAgent(assistant, post(), { ...user, allowedTools });
  allowedTools.length = 0;
  const response = await first;
  assert.equal(response.status, 200);
  const threadId = response.headers.get('X-Thread-Id');
  const same = await handleAgent(assistant, post(), { ...user, threadId, allowedTools: ['stock', 'stock'] });
  assert.equal(same.status, 200);
  const denied = await handleAgent(assistant, post(), { ...user, threadId, allowedTools: [] });
  assert.equal(denied.status, 404);
  assert.equal((await handleAgent(assistant, post(), { ...user, threadId })).status, 404);
  assert.equal(
    (await handleAgent(assistant, post(), { ...user, allowedTools: [], budget: { limitTokens: 34 } })).status,
    429,
  );
  for (const invalid of [['typo'], null, 'stock', undefined, ['__proto__'], Array(1)]) {
    await assert.rejects(handleAgent(assistant, post(), { ...user, allowedTools: invalid }), /allowedTools/);
  }
  assert.equal(
    (await handleAgent(assistant, post({ message: 'red', allowedTools: ['stock'] }), { ...user, allowedTools: [] }))
      .status,
    400,
  );
});

test('denied reads and raw SDK tools stay out of routing, generation and dispatch', async () => {
  const { MockLanguageModelV3 } = await import('ai/test');
  const emitted = [];
  let calls = 0;
  const model = new MockLanguageModelV3({
    async doGenerate({ tools }) {
      emitted.push(tools?.map((t) => t.name) ?? []);
      const name = emitted.length === 1 ? 'secretRead' : 'secretAction';
      return {
        content: [{ type: 'tool-call', toolCallId: crypto.randomUUID(), toolName: name, input: '{}' }],
        finishReason: { unified: 'tool-calls', raw: undefined },
        usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
        warnings: [],
      };
    },
  });
  const decisions = [];
  const provider = {
    models: { routine: model, reasoning: model, advanced: model },
    async jev(input) {
      decisions.push(input.questions);
      return localProvider.jev(input);
    },
  };
  const options = { description: 'Hidden service', inputSchema: z.object({}), execute: () => ++calls };
  const assistant = createAgent({
    provider,
    tools: {
      secretRead: tool({ ...options, kind: ToolKind.Read }),
      secretAction: tool({ ...options, kind: ToolKind.Action, approval: 'required', preview: () => ({ revision: '1', summary: 'Reserve', changes: {} }) }),
      stock: tool({ ...options, kind: ToolKind.Read, description: 'Available stock' }),
    },
  });
  const response = await handleAgent(assistant, post(), { ...session('a', 12), allowedTools: ['stock'] });
  assert.ok(!response.ok);
  assert.ok(emitted.length >= 1);
  assert.deepEqual(emitted[0], ['stock']);
  assert.doesNotMatch(JSON.stringify([decisions, emitted]), /secretRead|secretAction|Hidden service/);
  assert.equal(calls, 0);
});

test('the shipped HTTP example uses the shared lookup and isolates changed grants', async () => {
  const agent = inventoryAgent(localProvider);
  const user = { tenantId: 'shop', userId: 'alice', inventory: { count: () => 12 }, allowedTools: ['stock'] };
  const session = {};
  for (const count of [12, 10]) {
    user.inventory.count = () => count;
    const previous = session.threadId;
    const res = await handleInventory(agent, post(), user, session);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).data.text, 'red: ' + count + ' bottles');
    assert.ok(session.threadId);
    if (previous) assert.equal(session.threadId, previous);
  }
  const denied = await handleInventory(agent, post(), { ...user, allowedTools: [] }, session);
  assert.equal(denied.status, 404);
  assert.equal(session.threadId, undefined);
});

test('the HTTP example enforces per-request limits and clears an invalid stored ID', async () => {
  let calls = 0;
  const agent = inventoryAgent({
    ...localProvider,
    jev(input) {
      calls++;
      return localProvider.jev(input);
    },
  });
  const session = { threadId: 'bad' };
  const user = {
    tenantId: 'shop',
    userId: 'alice',
    inventory: { count: () => 12 },
    allowedTools: ['stock'],
    limits: { maxTokens: 0 },
  };
  assert.equal((await handleInventory(agent, post(), user, session)).status, 404);
  assert.equal(session.threadId, undefined);
  const denied = await handleInventory(agent, post(), user, session);
  assert.equal(denied.status, 429);
  const hidden = Object.defineProperty({}, 'maxTokens', { value: 0 });
  const blocked = await handleInventory(agent, post(), { ...user, limits: hidden }, session);
  assert.equal(blocked.status, 429);
  await assert.rejects(handleAgent(agent, post(), Object.create({ maxTokens: 0 })), /plain request options/);
  await assert.rejects(handleAgent(agent, post(), { budget: { limitTokens: 100, maxTokens: 0 } }), /limits.maxTokens/);
  assert.equal(calls, 0);
  await assert.rejects(handleAgent(agent, post(), { maxTokens: 0 }), /Unsupported request option/);
  await assert.rejects(handleAgent(agent, post(), { limits: [] }), /plain limits/);
  await assert.rejects(handleAgent(agent, post(), { limits: { misspelled: 1 } }), /Unknown invocation limit/);
});

test('the first concurrent turns of a session share one thread and a failed request releases the queue', async () => {
  const agent = inventoryAgent(localProvider);
  const user = { tenantId: 'shop', userId: 'alice', inventory: { count: () => 12 }, allowedTools: ['stock'] };
  const chat = {};
  const failed = handleInventory(agent, post(), { ...user, limits: [] }, chat);
  const first = handleInventory(agent, post(), user, chat);
  const second = handleInventory(agent, post({ message: 'blue' }), user, chat);
  await assert.rejects(failed);
  const responses = await Promise.all([first, second]);
  assert.ok(chat.threadId);
  for (const response of responses) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('X-Thread-Id'), chat.threadId);
  }
});
test('preflight failures complete the iterator without starting a metered run', async () => {
  const observed = [];
  const agent = server({ onEvent: (event) => observed.push(event) });
  for (const [message, options] of [
    [' ', {}],
    ['red', { threadId: 'invalid' }],
  ]) {
    const { events, result } = agent.runStreamed(message, options);
    const emitted = [];
    for await (const event of events) emitted.push(event.type);
    assert.deepEqual(emitted, ['run.completed']);
    assert.equal((await result).usage.totalTokens, 0);
  }
  assert.deepEqual(observed, []);
});

test('malformed thread ids do not enter storage or inference', async () => {
  const agent = server();
  for (const turn of [
    await agent.run('red', { threadId: 'bad' }),
    await agent.runStreamed('red', { threadId: 'bad' }).result,
  ]) {
    assert.equal(turn.errorCode, 'thread_not_found');
    assert.equal(turn.toResponse().status, 404);
    assert.equal(turn.usage.totalTokens, 0);
  }
});

test('queued turns capture the ceiling at admission', async () => {
  const agent = inventoryAgent(localProvider);
  const user = { tenantId: 'shop', userId: 'alice', inventory: { count: () => 12 }, allowedTools: ['stock'] };
  const chat = {};
  const first = handleInventory(agent, post(), user, chat);
  const limits = { maxTokens: 0 };
  const second = handleInventory(agent, post(), { ...user, limits }, chat);
  limits.maxTokens = 100;
  assert.equal((await first).status, 200);
  assert.equal((await second).status, 429);
});

test('HTTP translates unsupported attachments and preserves unrelated host errors', async () => {
  const agent = createAgent({ provider: localProvider });
  const client = createAgentClient({
    endpoint: 'https://example.test/chat',
    fetch: (url, init) => handlePost(new Request(url, init), (message, signal) => agent.run(message, { signal })),
  });
  await assert.rejects(client.send({ content: [
    { type: 'image', mediaType: 'image/png', data: Uint8Array.of(1) },
  ] }), { status: 415, code: 'unsupported_media_type' });
  await assert.rejects(handlePost(post(), () => { throw new Error('host'); }), /host/);
});
