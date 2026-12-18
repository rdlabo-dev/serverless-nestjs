import assert from 'node:assert/strict';
import test from 'node:test';
import { createStructuredAgent } from '../dist/agent/response.js';
import { StructuredThreadError } from '../dist/conversation/thread-error.js';
import { ReplyTool } from '@agent-inside/core/structured';
import { structuredRuntime } from '../dist/agent/structured.js';
import { defineAction, defineProposal, defineRead } from '../dist/tools/terminal.js';
import { transcriptFormat } from '@agent-inside/core/context';
import { z } from 'zod';

const models = { routine: 'small', reasoning: 'medium', advanced: 'large' };
function message(text) {
  return {
    status: 'calls',
    calls: [{ name: ReplyTool.Answer, args: { message: text } }],
    tokens: 2,
  };
}
function answer(choice) {
  return { type: 'choice', choice, confidence: 1 };
}
function request(body) {
  return new Request('https://app.test/', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}
async function collect(events) {
  const received = [];
  for await (const event of events) received.push(event);
  return received;
}

function repository() {
  const rows = new Map();
  return {
    rows,
    async load(id) {
      return rows.has(id) ? JSON.stringify({ schemaVersion: 1, state: rows.get(id) }) : undefined;
    },
    async save(id, state) {
      rows.set(id, JSON.parse(state).state);
    },
  };
}
function setup(options = {}, generate = (_, index) => message('reply-' + index)) {
  const seen = [];
  const provider = {
    async jev({ questions }) {
      return {
        tokens: 1,
        answers: questions.difficulty ? { difficulty: answer('routine') } : { review: answer('accept') },
      };
    },
    async transport(query) {
      seen.push(query);
      return generate(query, seen.length);
    },
  };
  return { agent: createStructuredAgent({ provider, models, ...options }), seen };
}

test('independent threads isolate raw dialogue and resume only after a successful turn', async () => {
  const { agent, seen } = setup();
  const a = agent.startThread(),
    b = agent.startThread();
  assert.notEqual(a.id, b.id);
  const first = await a.run('red');
  assert.equal(first.text, 'reply-1');
  assert.equal(first.threadId, a.id);
  assert.equal(first.usage.totalTokens, 4);
  await b.run('blue');
  await agent.resumeThread(a.id).run('again');
  assert.doesNotMatch(JSON.stringify(seen[1].input), /red|reply-1/);
  assert.match(JSON.stringify(seen[2].input), /red.*reply-1.*again/);
  assert.doesNotMatch(JSON.stringify(seen[2].input), /blue|reply-2/);
});

test('a new assistant can resume from an authorized store without access to another store', async () => {
  const threads = repository();
  const original = setup({ threads }).agent.startThread();
  await original.run('stored');
  const next = setup({ threads });
  await next.agent.resumeThread(original.id).run('continue');
  assert.match(JSON.stringify(next.seen), /stored/);
  const foreign = setup({ threads: repository() });
  const handle = foreign.agent.resumeThread(original.id);
  await assert.rejects(handle.run('no'), e => e instanceof StructuredThreadError && e.response.status === 404);
  assert.equal((await handle.handle(request({ message: 'no' }))).status, 404);
  assert.equal(foreign.seen.length, 0);
  assert.throws(() => foreign.agent.resumeThread('../unknown'), TypeError);
});

test('aborting an unfinished upload releases the next turn', async () => {
  const thread = setup({ threads: repository() }).agent.startThread();
  const controller = new AbortController();
  const slow = new Request(request({ message: 'slow' }), { signal: controller.signal });
  const started = Promise.withResolvers();
  const body = Promise.withResolvers();
  slow.json = () => {
    started.resolve();
    return body.promise;
  };
  const first = thread.handle(slow);
  await started.promise;
  const next = thread.handle(request({ message: 'next' }));
  controller.abort();
  const response = await Promise.race([first, new Promise(done => setImmediate(done))]);
  body.resolve({ message: 'slow' });
  assert.equal(response?.status, 499);
  assert.equal((await next).status, 200);
});

test('cancelling during storage load returns 499 without running the model', async () => {
  const threads = repository();
  const controller = new AbortController();
  threads.load = async () => {
    controller.abort();
  };
  const { agent, seen } = setup({ threads });
  const thread = agent.startThread();
  const response = await thread.handle(new Request(request({ message: 'first' }), { signal: controller.signal }));
  assert.equal(response.status, 499);
  assert.deepEqual(seen, []);
  assert.equal(threads.rows.size, 0);
  assert.equal((await thread.handle(request({ message: 'next' }))).status, 200);
});

test('cancel a queued POST without consuming its body', async () => {
  const thread = setup({ threads: repository() }).agent.startThread();
  const { promise, resolve } = Promise.withResolvers();
  const slow = request({ message: 'first' });
  slow.json = () => promise;
  const first = thread.handle(slow);
  const controller = new AbortController();
  const next = new Request(request({ message: 'second' }), { signal: controller.signal });
  const second = thread.handle(next);
  controller.abort();
  const response = await Promise.race([second, new Promise(done => setImmediate(done))]);
  resolve({ message: 'first' });
  await Promise.all([first, second]);
  assert.equal(response?.status, 499);
  assert.equal(next.bodyUsed, false);
});

test('HTTP parsing, streaming and a second assistant queue behind the same save', async () => {
  const threads = repository();
  const original = setup({ threads }).agent.startThread();
  const first = original.handle(request({ message: 'first' }));
  const other = setup({ threads });
  const { events, result } = other.agent.resumeThread(original.id).runStreamed('second');
  const third = original.run('third');
  assert.deepEqual((await (await first).json()).data, { message: 'reply-1' });
  const observed = await collect(events);
  assert.deepEqual(
    observed.map(e => (e.type === 'stage.started' ? e.stage : e.type)),
    [
      'run.started',
      'classify',
      'stage.completed',
      'route.selected',
      'generate',
      'stage.completed',
      'review',
      'stage.completed',
      'review.completed',
      'tool.started',
      'tool.completed',
      'run.completed',
    ],
  );
  assert.deepEqual(observed.at(-1).result, await result);
  await third;
  assert.deepEqual(
    threads.rows
      .values()
      .next()
      .value.recent.filter((_, i) => i % 2 === 0),
    ['first', 'second', 'third'],
  );
});

test('state injection and empty messages never start a turn', async () => {
  const { agent, seen } = setup();
  const handle = agent.startThread();
  for (const body of [{ message: 'hi', state: {} }, { message: 'hi', threadId: handle.id }, { message: '  ' }])
    assert.equal((await handle.handle(request(body))).status, 400);
  await assert.rejects(handle.run(' '), TypeError);
  assert.equal(seen.length, 0);
});

test('cancellation during generation settles the turn but never advances the timeline', async () => {
  const threads = repository();
  const controller = new AbortController();
  let settled;
  const { agent } = setup(
    {
      threads,
      budget: {
        maxOutputTokens: 32,
        async reserve() {
          return {
            async settle(usage) {
              settled = usage;
            },
          };
        },
      },
    },
    () => {
      controller.abort();
      return message('late');
    },
  );
  const handle = agent.startThread();
  await assert.rejects(handle.run('cancel', { signal: controller.signal }), { name: 'AbortError' });
  assert.equal(threads.rows.size, 0);
  assert.equal(settled.totalTokens, 3);
});

test('a failed save rejects the stream and releases the queue', async () => {
  const threads = repository();
  const save = threads.save;
  threads.save = async () => {
    throw Error('offline');
  };
  const thread = setup({ threads }).agent.startThread();
  const { events, result } = thread.runStreamed('attempt');
  await assert.rejects(collect(events), /offline/);
  await assert.rejects(result, /offline/);
  threads.save = save;
  await thread.run('retry');
  assert.deepEqual(threads.rows.values().next().value.recent, ['retry', 'reply-2']);
});

test('the same account covers all threads and no partial turn is saved', async () => {
  const threads = repository();
  const { agent, seen } = setup({ threads, budget: { limitTokens: 5 } });
  const first = agent.startThread();
  assert.deepEqual((await first.run('ok')).budget, { limitTokens: 5, usedTokens: 4, remainingTokens: 1 });
  await assert.rejects(agent.startThread().run('stopped'), e => e.response.status === 429 && e.usage.totalTokens === 1);
  assert.equal((await first.handle(request({ message: 'denied' }))).status, 429);
  assert.equal(threads.rows.size, 1);
  assert.equal(seen.length, 1);
});

test('read results survive resumption but progress events only expose the name', async () => {
  const threads = repository();
  const tools = [defineRead('stock', 'Read stock', z.object({}), () => ({ value: 'private-fact' }))];
  const { agent } = setup({ threads, tools }, (_, i) =>
    i === 1 ? { status: 'calls', calls: [{ name: 'stock', args: {} }], tokens: 2 } : message('seven'),
  );
  const thread = agent.startThread();
  const events = await collect(thread.runStreamed('stock?').events);
  assert.ok(events.some(e => e.type === 'tool.started' && e.name === 'stock'));
  assert.doesNotMatch(JSON.stringify(events), /private-fact/);
  const next = setup({ threads, tools });
  await next.agent.resumeThread(thread.id).run('repeat');
  assert.match(JSON.stringify(next.seen), /private-fact/);
});

test('a fixed conversation cannot silently become shared thread memory', () => {
  const { agent } = setup({ memory: { load: async () => undefined, async save() {} } });
  assert.throws(() => agent.startThread(), /fixed/);
});

const timeline = transcriptFormat({
  tags: { user: 'Q ', assistant: 'A ', events: ['UI '] },
  maxTextLength: 100,
  metadata: date => ({ date }),
  facts: () => ({}),
});
const rows = [
  { speaker: 'user', id: 'u', time: 1, text: 'old' },
  { speaker: 'assistant', id: 'a', time: 2, text: 'done' },
  { speaker: 'user', id: 'q', time: 3, text: 'retry' },
];
test('client-owned threads retain trailing UI events and report a saved question once', () => {
  const previous = timeline.openTurn([], 'old', { date: String });
  previous.event('UI ', 'stale');
  previous.reply('done');
  previous.event('UI ', 'next');
  assert.throws(() => previous.event('Q ', 'injected'));
  const turn = timeline.openTurn(rows, 'retry', {
    date: String,
    saved: rows[2],
    previous,
  });
  const packed = turn.request({}, { maxBytes: 4096 });
  assert.deepEqual(packed.messages, ['Q old', 'A done', 'UI next', 'Q retry']);
  assert.deepEqual(packed.observations.at(-1).origin, { id: 'q', time: 3, date: '3' });
  assert.deepEqual(turn.request({}, { maxBytes: 4096 }), packed);
});
test('a filtered selection cannot inherit an unrelated summary or UI operation', () => {
  const turn = timeline.openTurn(rows, 'new', {
    date: String,
    previous: { events: ['UI stale'] },
    include: () => false,
  });
  const request = turn.request({}, { maxBytes: 4096 });
  assert.deepEqual(request.messages, ['Q new']);
  assert.equal(request.memory, undefined);
});

test('changing selection drops old screen actions even when the destination has prior turns', () => {
  const previous = { scope: 'B', events: ['UI private B'] };
  const open = scope => timeline.openTurn(rows, 'again', { date: String, scope, previous, include: q => q.id === 'u' });
  assert.deepEqual(open('A').request({}, { maxBytes: 4096 }).messages, ['Q old', 'A done', 'Q again']);
  assert.deepEqual(open('B').request({}, { maxBytes: 4096 }).messages, ['Q old', 'A done', 'UI private B', 'Q again']);
  assert.equal(open('A').request({}, { maxBytes: 4096 }).memory, undefined);
});

for (const status of ['completed', 'confirmation_required', 'proposed']) {
  test('keeps typed ' + status + ' replies and stores only a safe status', async () => {
    const threads = repository();
    let writes = 0;
    const schema = z.strictObject({ code: z.string() });
    const operation =
      status === 'proposed'
        ? defineProposal('change', 'Change', schema)
        : defineAction('change', 'Change', schema, {
            approval: status === 'completed' ? 'not_required' : 'required',
            preview: () => ({ revision: '1', summary: 'Reserve', changes: {} }),
            execute: async () => ({ writes: ++writes, token: 'private-result' }),
          });
    const { replyTools } = await import('../dist/tools/replies.js');
    const tools = [operation, ...replyTools().tools];
    const { agent } = setup({ tools, threads }, () => ({
      status: 'calls',
      calls: [{ name: 'change', args: { code: 'private-argument' } }],
      tokens: 2,
    }));
    const thread = agent.startThread();
    const turn = await thread.run('change');
    assert.equal(turn.reply.status, status);
    assert.equal(writes, status === 'completed' ? 1 : 0);
    if (writes) assert.equal(turn.reply.result.token, 'private-result');
    else assert.equal(turn.reply.proposal.args.code, 'private-argument');
    assert.ok(turn.text.length);
    assert.doesNotMatch(JSON.stringify(threads.rows.values().next().value), /private-/);
    const next = setup({ threads, tools });
    await next.agent.resumeThread(thread.id).run('continue');
    assert.ok(JSON.stringify(next.seen).includes(turn.text));
    assert.equal(writes, status === 'completed' ? 1 : 0);
  });
}

for (const stage of ['classify', 'generate', 'review', 'tool']) {
  test('aborting on ' + stage + ' prevents that operation', async () => {
    const controller = new AbortController();
    const started = [];
    const assistant = structuredRuntime({
      models,
      async jev({ questions }) {
        started.push(questions.difficulty ? 'classify' : 'review');
        return {
          answers: questions.difficulty ? { difficulty: answer('routine') } : { review: answer('accept') },
          tokens: 1,
        };
      },
      async transport() {
        started.push('generate');
        return { status: 'calls', calls: [{ name: 'change', args: {} }], tokens: 1 };
      },
      tools: [
        defineAction('change', 'Change', z.object({}), {
          approval: 'not_required',
          async preview() {
            started.push('tool');
            return { revision: '1', summary: 'Change', changes: {} };
          },
          async execute() {
            throw Error('unexpected write');
          },
        }),
      ],
      aborted: () => 'aborted',
      exhausted: () => 'exhausted',
      unavailable: () => 'offline',
    });
    const result = await assistant.ask('change', controller.signal, event => {
      if ((event.type === 'tool.started' ? 'tool' : event.stage) === stage) controller.abort();
    });
    assert.equal(result.reply, 'aborted');
    assert.deepEqual(
      started,
      ['classify', 'generate', 'review'].slice(0, ['classify', 'generate', 'review', 'tool'].indexOf(stage)),
    );
  });
}

test('scoped storage keys isolate tenants, users, delimiters and legacy handles', async () => {
  const threads = repository();
  const { agent, seen } = setup({ threads });
  const scope = ['a/b', 'c'];
  const original = agent.thread({ scope });
  scope[0] = 'changed';
  await original.run('private');
  const id = original.id;
  for (const foreign of [
    ['a', 'b/c'],
    ['changed', 'c'],
    ['a/b', 'other'],
  ]) {
    await assert.rejects(agent.thread({ scope: foreign, id }).run('foreign'), e => e.response.status === 404);
  }
  await assert.rejects(agent.resumeThread(id).run('legacy'), e => e.response.status === 404);
  for (const invalid of [null, [], [''], ['x', '  '], ['x', 1], Array(2), 'user'])
    assert.throws(() => agent.thread({ scope: invalid }), /scope/);
  assert.throws(() => agent.thread({ scope, id: '' }), /thread id/);
  assert.equal(seen.length, 1);
  const resume = () => agent.thread({ scope: ['a/b', 'c'], id });
  await Promise.all([resume().run('second'), resume().run('third')]);
  assert.match(JSON.stringify(seen[2].input), /private.*second.*third/);
});

test('unscoped structured methods never discard an owner supplied by a JavaScript caller', () => {
  const { agent, seen } = setup();
  const scope = ['tenant', 'staff'];
  const { id } = agent.thread({ scope });
  assert.throws(() => agent.startThread({ scope }), /scope/);
  assert.throws(() => agent.resumeThread(id, { scope }), /scope/);
  assert.equal(agent.thread({ scope, id }).id, id);
  assert.deepEqual(seen, []);
});

test('structured SSE headers do not close the run while generation is pending', async () => {
  let release;
  const gate = new Promise(resolve => {
    release = resolve;
  });
  const events = [];
  const { agent } = setup({ onEvent: e => events.push(e) }, async () => {
    await gate;
    return message('private');
  });
  const response = await agent.handle(request({ message: 'private' }), { stream: true });
  assert.match(response.headers.get('content-type'), /event-stream/);
  assert.equal(events[0].type, 'run.started');
  assert.ok(!events.some(e => e.type === 'run.completed'));
  release();
  const body = await response.text();
  assert.doesNotMatch(body, /runId|stepId/);
  assert.equal(events.filter(e => e.type === 'run.completed').length, 1);
  assert.equal(events.at(-1).totalTokens, 4);
  assert.doesNotMatch(JSON.stringify(events), /private/);
});

test('custom presentation cannot turn a provider failure into an observed success', async () => {
  const events = [];
  const { agent } = setup({ onEvent: e => events.push(e), unavailable: () => ({ message: 'custom' }) }, () => ({
    status: 'unavailable',
    tokens: 5,
  }));
  const result = await agent.run('question');
  assert.equal(result.reply.message, 'custom');
  assert.equal(events.at(-1).status, 'error');
  assert.equal(events.at(-1).errorCode, 'unavailable');
  assert.equal(events.at(-1).totalTokens, 6);
});
test('thread HTTP observes lock release failures after a successful write', async () => {
  const events = [];
  const threads = {
    ...repository(),
    async withLock(key, work) {
      await work();
      throw Error('release');
    },
  };
  const { agent } = setup({ threads, onEvent: e => events.push(e) });
  await assert.rejects(agent.startThread().handle(request({ message: 'question' })), /release/);
  assert.deepEqual(
    events.filter(e => e.type === 'run.completed').map(e => [e.status, e.totalTokens]),
    [['error', 4]],
  );
});

test('custom admission denials share the same code across turn and observer without rewriting HTTP', async () => {
  const { createAgent } = await import('./runtime-fixture.mjs');
  for (const [status, code] of [
    [403, 'forbidden'],
    [429, 'budget_exceeded'],
    [503, 'unavailable'],
  ]) {
    const events = [];
    const options = {
      budget: {
        maxTurnTokens: 1000,
        maxOutputTokens: 50,
        reserve: async () => ({ reply: new Response('original', { status }) }),
      },
      onEvent: e => events.push(e),
    };
    const provider = { models, jev: assert.fail, transport: assert.fail };
    const agent = createAgent({ provider, ...options });
    const turn = await agent.run('hi');
    assert.equal(turn.errorCode, code);
    assert.equal(turn.toResponse().status, status);
    assert.equal(await turn.toResponse().text(), 'original');
    await createStructuredAgent({ provider, ...options }).run('hi');
    assert.deepEqual(
      events.filter(e => e.type === 'run.completed').map(e => e.errorCode),
      [code, code],
    );
  }
});

test('a live reply excludes private transcript fields and always keeps the current question', () => {
  const format = transcriptFormat({
    tags: { user: 'Q ', assistant: 'A ' },
    maxTextLength: 100,
    metadata: () => ({}),
    facts: row => row,
  });
  const turn = format.openTurn([], 'hello', { date: String });
  for (const trimTail of ['messages', 'observations', 'memory'])
    assert.throws(() => turn.request({}, { maxBytes: 20, trimTail }), /Cannot trim/);
  turn.reply('safe', {
    ...rows[1],
    context: 'private',
    checkpoint: { summary: 'secret' },
    stock: 5,
    turn: 3,
  });
  const wire = turn.request({}, { maxBytes: 4096 });
  assert.deepEqual(wire.messages, ['Q hello', 'A safe']);
  assert.deepEqual(JSON.parse(JSON.stringify(wire.observations)), [{ turn: 1, stock: 5 }]);
});

test('structured results report unknown usage consistently across run, threads and HTTP', async () => {
  const { agent } = setup({}, () => ({ ...message('ok'), usageStatus: 'unknown' }));
  const once = await agent.run('red');
  const thread = agent.startThread();
  const streamed = thread.runStreamed('red');
  await collect(streamed.events);
  for (const { usage } of [once, await streamed.result, await thread.run('again')]) {
    assert.equal(usage.totalTokens, null);
    assert.equal(usage.inputTokens, null);
    assert.equal(usage.outputTokens, null);
    assert.ok(usage.entries.length > 0);
    assert.ok(usage.calls.length > 0);
  }
  const response = await thread.handle(request({ message: 'red' }));
  assert.deepEqual((await response.json()).meta.usage, { totalTokens: null });
});
