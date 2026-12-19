import { lockedStore } from './action-fixture.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentClient } from '@agent-inside/core/client';
import { inventoryAgent } from '../../../../examples/typescript/server.mjs';
import { localProvider } from '../../../../examples/typescript/support/local-provider.mjs';

const endpoint = 'https://example.test/chat';
function post(signal) {
  return new Request(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: 'red' }),
    signal,
  });
}
function options(count) {
  return { context: { canReadStock: true, inventory: { count }, secret: 'private-ctx' }, threadId: null };
}

test('the client receives progress before the read finishes and the same public reply as JSON', async () => {
  const agent = inventoryAgent(localProvider);
  const ready = Promise.withResolvers();
  let reads = 0;
  let run;
  const stages = [];
  const client = createAgentClient({
    endpoint,
    async fetch(url, init) {
      run = agent.runStreamed(
        new Request(url, init),
        options(() => {
          reads++;
          return ready.promise;
        }),
      );
      const response = await run.toResponse();
      assert.match(response.headers.get('content-type'), /event-stream/);
      return response;
    },
  });
  const reply = await client.send('red', {
    onProgress(stage) {
      stages.push(stage);
      if (stage === 'tool') ready.resolve(12);
    },
  });
  assert.ok(stages.includes('tool'));
  assert.equal(reads, 1);
  assert.equal(reply.data.text, 'red: 12 bottles');
  const result = await run.result;
  assert.equal(reply.data.text, result.text);
  assert.deepEqual(reply.meta, (await result.toResponse().json()).meta);
  await assert.rejects(run.toResponse(), /consum/i);
  await assert.rejects(Array.fromAsync(run.events), /consum/i);
});

test('streaming keeps early errors as HTTP and does not publish server diagnostics', async () => {
  const agent = inventoryAgent(localProvider);
  const settings = options(() => 12);
  const unknown = agent.runStreamed(post(), { ...settings, threadId: crypto.randomUUID() });
  assert.equal((await unknown.toResponse()).status, 404);
  const thread = agent.startThread();
  const run = thread.runStreamed(post(), { context: settings.context });
  const body = await (await run.toResponse()).text();
  assert.doesNotMatch(body, /private-ctx|runId|trace|verdict|stock|toolCallId/);
  assert.equal(body.match(/event: reply/g)?.length, 1);
  assert.equal((await run.result).threadId, thread.id);
  const next = thread.runStreamed('red', { context: settings.context });
  await Array.fromAsync(next.events);
  await assert.rejects(next.toResponse(), /consum/i);
});

test('disconnect cancels the same invocation', async () => {
  const agent = inventoryAgent(localProvider);
  const wait = Promise.withResolvers();
  const run = agent.runStreamed(
    post(),
    options(() => wait.promise),
  );
  const response = await run.toResponse();
  await response.body.cancel();
  wait.resolve(12);
  assert.equal((await run.result).finishReason, 'cancelled');
});

for (const source of ['request', 'options', 'control']) {
  test(source + ' cancellation while reading a body prevents dispatch', async () => {
    const controller = new AbortController();
    const body = new TransformStream();
    const request = new Request(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      duplex: 'half',
      body: body.readable,
      signal: source === 'request' ? controller.signal : undefined,
    });
    const agent = inventoryAgent(localProvider);
    let reads = 0;
    const run = agent.runStreamed(request, {
      ...options(() => ++reads),
      signal: source === 'options' ? controller.signal : undefined,
    });
    if (source === 'control') run.cancel();
    else controller.abort();
    try {
      assert.equal((await run.toResponse()).status, 499);
    } finally {
      await body.writable.abort();
    }
    assert.equal(reads, 0);
  });
}

for (const source of ['request', 'options', 'control']) {
  test(source + ' cancels a queued POST without releasing the preceding turn', async () => {
    const thread = inventoryAgent(localProvider).startThread();
    const reads = [];
    const { context } = options(sku => {
      reads.push(sku);
      return 12;
    });
    const body = new TransformStream();
    const first = thread.run(
      new Request(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        duplex: 'half',
        body: body.readable,
      }),
      { context },
    );
    const controller = new AbortController();
    const request = post(source === 'request' ? controller.signal : undefined);
    const waiting = source === 'control' ? thread.runStreamed(request, { context }) : undefined;
    const second =
      waiting?.result ?? thread.run(request, { context, signal: source === 'options' ? controller.signal : undefined });
    await new Promise(resolve => setImmediate(resolve));
    if (waiting) waiting.cancel();
    else controller.abort();
    const third = thread.run('blue', { context });
    try {
      const settled = await Promise.race([second, new Promise(resolve => setImmediate(resolve))]);
      assert.equal(settled?.finishReason, 'cancelled');
      assert.equal((await (waiting ? waiting.toResponse() : settled.toResponse())).status, 499);
      assert.equal(request.bodyUsed, false);
      assert.deepEqual(reads, []);
    } finally {
      const writer = body.writable.getWriter();
      await writer.write(new TextEncoder().encode('{"message":"red"}'));
      await writer.close();
      await Promise.all([first, second, third]);
    }
    assert.equal(request.bodyUsed, false);
    assert.deepEqual(reads, ['red', 'blue']);
  });
}

test('an error after progress produces a single sanitized terminal event', async () => {
  const agent = inventoryAgent(localProvider, {
    conversations: {
      async load() {},
      async save() {
        throw Error('private-storage-error');
      },
    },
  });
  const run = agent.runStreamed(post(), { scope: ['venue'], context: options(() => 12).context });
  const body = await (await run.toResponse()).text();
  assert.match(body, /event: progress/);
  assert.equal(body.match(/event: error/g)?.length, 1);
  assert.doesNotMatch(body, /event: reply|private-storage-error|12 bottles/);
});

test('opening SSE keeps the thread locked until storage commits', async () => {
  const store = lockedStore();
  const originalSave = store.save;
  const saving = Promise.withResolvers();
  const release = Promise.withResolvers();
  let saves = 0;
  store.save = async (key, value) => {
    saves++;
    saving.resolve();
    await release.promise;
    await originalSave(key, value);
  };
  const thread = inventoryAgent(localProvider, { conversations: store }).startThread({ scope: ['venue'] });
  const settings = { context: options(() => 12).context };
  const first = thread.runStreamed(post(), settings);
  const response = await first.toResponse();
  await saving.promise;
  const next = thread.run(post(), settings);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(saves, 1);
  release.resolve();
  assert.equal((await first.result).finishReason, 'completed');
  assert.match(await response.text(), /event: reply/);
  assert.equal((await next).finishReason, 'completed');
  assert.equal(saves, 2);
  assert.equal(store.rows.size, 1);
});

test('budget refusal before progress retains its HTTP status', async () => {
  const agent = inventoryAgent(localProvider);
  const run = agent.runStreamed(post(), {
    ...options(() => assert.fail('over budget')),
    budget: { limitTokens: 1, usedTokens: 1 },
  });
  const response = await run.toResponse();
  assert.equal(response.status, 429);
  assert.equal((await response.json()).code, 'budget_exceeded');
});

for (const mode of ['valid', 'invalid', 'cancelled']) {
  test('a slow ' + mode + ' POST keeps its place before the next text turn', async () => {
    const reads = [];
    const thread = inventoryAgent(localProvider).startThread();
    const { context } = options(sku => {
      reads.push(sku);
      return 12;
    });
    const body = new TransformStream();
    const request = new Request(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      duplex: 'half',
      body: body.readable,
    });
    const first = thread.runStreamed(request, { context });
    const second = thread.run('blue', { context });
    await new Promise(resolve => setImmediate(resolve));
    if (mode === 'cancelled') {
      first.cancel();
      await body.writable.abort();
    } else {
      const writer = body.writable.getWriter();
      await writer.write(new TextEncoder().encode(mode === 'valid' ? '{"message":"red"}' : '{'));
      await writer.close();
    }
    assert.equal(
      (await first.result).finishReason,
      mode === 'valid' ? 'completed' : mode === 'invalid' ? 'error' : 'cancelled',
    );
    assert.equal((await second).finishReason, 'completed');
    assert.deepEqual(reads, mode === 'valid' ? ['red', 'blue'] : ['blue']);
  });
}
