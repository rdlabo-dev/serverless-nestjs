import { createAgent } from '@agent-inside/core';
import { immediateReply } from '@agent-inside/core';
import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { ToolKind, tool } from '@agent-inside/core';
import { workersProvider } from '@agent-inside/core/cloudflare';
import { screenStep } from '@agent-inside/core/context/schema';
import { transcriptFormat } from '@agent-inside/core/context';

const provider = workersProvider(
  {
    run() {
      assert.fail('plan must not infer');
    },
  },
  'test',
);
const base = { schema: z.object({}), reply: message => ({ message }) };
const input = { memory: { checkpoint: { through: 'a', summary: 'unrelated history' } } };

for (const transcript of [undefined, { read: () => ({ latest: 'hello', history: [] }) }]) {
  test('prepare returns only typed immediate successes or HTTP errors, transcript=' + !!transcript, async () => {
    const data = { message: 'Select a shop', budget: 42 };
    const screen = prepare => createAgent({ model: provider, tools: {}, request: { ...base, transcript, prepare } });
    function send(agent, accept) {
      return agent.handle(
        new Request('https://app.test', {
          method: 'POST',
          body: '{}',
          headers: { accept },
        }),
      );
    }
    const routes = [
      agent => agent.plan({}),
      agent => agent.run({}),
      agent => send(agent, 'application/json'),
      agent => send(agent, 'text/event-stream'),
    ];
    for (const route of routes) {
      const response = await route(screen(async () => immediateReply(data)));
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await response.json(), {
        data,
        meta: { threadId: null, usage: { totalTokens: 0 } },
      });
      for (const status of [403, 503]) {
        const error = new Response('denied', { status });
        assert.equal(await route(screen(() => error)), error);
      }
      for (const status of [200, 204, 302]) {
        await assert.rejects(route(screen(() => new Response(null, { status }))), /immediateReply/);
      }
    }
  });
}

test('host context stays request-local and separate from transcript input and public facts', async () => {
  const staff = { canRead: true, secret: 'server-only' };
  const canRead = context => context.canRead;
  const stock = tool({
    kind: 'read',
    description: 'Check stock',
    inputSchema: z.object({}),
    enabled: canRead,
    execute(_, { context }) {
      assert.equal(context, staff);
      return { message: '12 bottles' };
    },
  });
  const handler = createAgent({
    model: provider,
    tools: { stock },
    request: {
      ...base,
      prepare: (_, context) => ({ context, message: 'stock' }),
    },
  });
  const [allowed, denied] = await Promise.all([
    handler.plan({}, { context: staff }),
    handler.plan({ context: staff }, { context: { canRead: false } }),
  ]);
  assert.deepEqual(await allowed.read('stock', {}), { message: '12 bottles' });
  assert.doesNotMatch(JSON.stringify(allowed.classification), /server-only/);
  await assert.rejects(denied.read('stock', {}), /Unavailable read/);

  const screen = createAgent({
    model: provider,
    tools: {},
    request: {
      ...base,
      schema: z.object({ context: z.unknown() }),
      transcript: { read: () => ({ latest: 'stock', history: [] }) },
      prepare(_, question, context) {
        assert.equal(question.latest, 'stock');
        return context === staff ? immediateReply({ message: 'ok' }) : new Response(null, { status: 403 });
      },
    },
  });
  const post = () => new Request('https://app.test', { method: 'POST', body: JSON.stringify({ context: staff }) });
  assert.equal((await screen.run({ context: {} }, { context: staff })).status, 200);
  assert.equal((await screen.handle(post(), { context: staff })).status, 200);
  assert.equal((await screen.handle(post())).status, 403);
});

test('immediate replies reject non-JSON data', async () => {
  const invalid = {
    optional: undefined,
    message: Promise.reject(Error('first')),
    extra: [Promise.reject(Error('second'))],
  };
  invalid.loop = invalid;
  assert.throws(() => immediateReply(invalid), TypeError);
  await new Promise(resolve => setImmediate(resolve));
  for (const value of [undefined, new Response(), { count: NaN }, Promise.resolve({ message: 'later' })])
    assert.throws(() => immediateReply(value), TypeError);
});

test('the selected payload cannot change after prepare creates an immediate reply', async () => {
  const data = { message: 'public' };
  const response = immediateReply(data);
  data.message = 'private';
  const reply = await createAgent({ model: provider, tools: {}, request: { ...base, prepare: () => response } }).run(
    {},
  );
  assert.deepEqual((await reply.json()).data, { message: 'public' });
});

test('load a selected record once after access, before inference, without sharing wider memory', async () => {
  let calls = 0;
  const context = { secret: 'private' };
  const selection = {
    kind: 'invoice',
    async load(auth) {
      calls++;
      assert.equal(auth, context);
      return { amount: 42 };
    },
  };
  const plan = await createAgent({
    model: provider,
    tools: {},
    request: { ...base, prepare: () => ({ message: 'this?', context, selection, data: { currency: 'USD' } }) },
  }).plan(input);
  assert.equal(calls, 1);
  assert.equal(plan.hasPriorContext, true);
  assert.equal(plan.memory, undefined);
  assert.equal(plan.data.amount, 42);
  assert.equal(plan.data.currency, 'USD');
  assert.deepEqual(plan.classification.context, { selectedRecord: 'invoice' });
  assert.ok(!JSON.stringify(plan).includes('private'));
  for (const prepare of [
    () => new Response(null, { status: 403 }),
    () => ({ message: 'no', context: null, selection }),
  ]) {
    assert.equal(
      (await createAgent({ model: provider, tools: {}, request: { ...base, prepare } }).plan(input)).status,
      403,
    );
  }
  assert.equal(calls, 1);
  const missing = { ...selection, load: async () => undefined };
  assert.equal(
    (
      await createAgent({
        model: provider,
        tools: {},
        request: { ...base, prepare: () => ({ message: 'gone', context, selection: missing }) },
      }).plan(input)
    ).status,
    403,
  );
});

test('isolation defaults discard wider memory while retaining authorized dialogue', async () => {
  const history = [
    { role: 'user', content: 'stock?' },
    { role: 'assistant', content: 'which color?' },
    { role: 'user', content: 'red' },
  ];
  function plan(settings) {
    return createAgent({
      model: provider,
      tools: {},
      request: { ...base, prepare: () => ({ message: 'red', history, ...settings }) },
    }).plan(input);
  }
  const selection = { kind: 'item', load: async () => ({ color: 'red' }) };
  for (const settings of [{ context: null }, { context: {}, selection }]) {
    const isolated = await plan(settings);
    assert.equal(isolated.memory, undefined);
    assert.deepEqual(isolated.dialogue, history);
    assert.equal(isolated.hasPriorContext, true);
    assert.deepEqual((await plan({ ...settings, isolated: false })).memory, input.memory);
  }
  assert.deepEqual((await plan({ context: {}, selection: { kind: 'item' } })).memory, input.memory);
  const single = await createAgent({
    model: provider,
    tools: {},
    request: { ...base, prepare: () => ({ context: null, message: 'hello' }) },
  }).plan(input);
  assert.equal(single.hasPriorContext, false);
});

test('step schema supplies the default answer length and prepare can override it', async () => {
  const stepSchema = screenStep({ maxLength: 80 });
  function plan(maxLength) {
    return createAgent({
      model: provider,
      tools: {},
      request: { ...base, stepSchema, prepare: () => ({ context: null, message: 'hello', maxLength }) },
    }).plan({});
  }
  assert.equal((await plan()).maxAnswerLength, 80);
  assert.equal((await plan(40)).maxAnswerLength, 40);
});

test('reject duplicate selected record hints', async () => {
  const request = {
    ...base,
    prepare: () => ({
      message: 'stock?',
      context: {},
      facts: { selectedRecord: 'other' },
      selection: { kind: 'wine' },
    }),
  };
  await assert.rejects(createAgent({ model: provider, tools: {}, request }).plan({}), /Duplicate routing fact/);
});

test('restore only projected observations and preserve wire indices across navigation', () => {
  const options = {
    tags: { user: 'Q ', assistant: 'A ', events: ['UI '] },
    maxTextLength: 300,
    metadata: () => ({}),
    facts: row => row,
  };
  const request = {
    messages: ['Q stock', 'A answer', 'UI click', 'Q red'],
    observations: [
      { turn: 1, items: ['red', 'blue'], private: 'never' },
      { turn: 2, items: ['click'] },
    ],
  };
  const result = transcriptFormat({
    ...options,
    evidence: row => ({ data: { items: row.items }, subjects: row.items }),
  }).read(request);
  assert.equal(result.history.length, 3);
  assert.deepEqual(result.mentionedSubjects, ['red']);
  assert.equal(JSON.parse(result.history[1].content).readTurn, 1);
  assert.ok(!JSON.stringify(result.history).includes('never'));
  assert.equal(transcriptFormat(options).read(request).history[1].content, 'answer');
});

test('one transcript supplies the authorized question and the model dialogue', async () => {
  const transcript = transcriptFormat({
    tags: { user: 'Q ', assistant: 'A ', events: ['UI '] },
    maxTextLength: 300,
    metadata: () => ({}),
    facts: row => row,
  });
  const options = { ...base, transcript, schema: z.object({ messages: z.array(z.string()) }) };
  let prepared = 0;
  const agent = createAgent({
    model: provider,
    tools: {},
    request: {
      ...options,
      prepare(input, question) {
        prepared++;
        assert.equal(question.latest, 'red');
        assert.equal(question.events[0].event, 'UI click');
        return { context: {} };
      },
    },
  });
  for (const messages of [[], ['Q    '], ['Q stock', 'A answer']]) {
    assert.equal((await agent.run({ messages })).status, 400);
  }
  assert.equal(prepared, 0);
  const request = { messages: ['Q stock', 'A answer', 'UI click', 'Q red'] };
  const plan = await agent.plan(request);
  assert.equal(prepared, 1);
  assert.equal(plan.message, 'red');
  assert.equal(plan.hasPriorContext, true);
  assert.ok(!JSON.stringify(plan).includes('UI click'));
  for (const override of [{ message: 'replacement' }, { history: [] }]) {
    await assert.rejects(
      createAgent({
        model: provider,
        tools: {},
        request: { ...options, prepare: () => ({ context: {}, ...override }) },
      }).plan(request),
      /transcript supplies/,
    );
  }
  const denied = createAgent({
    model: provider,
    tools: {},
    request: { ...options, prepare: () => new Response(null, { status: 403 }) },
  });
  assert.equal((await denied.plan(request)).status, 403);
});

test('screen reply defaults survive explicit undefined values', async () => {
  const { screenReply } = await import('@agent-inside/core/structured');
  assert.deepEqual(
    screenReply('hello', {
      action: undefined,
      fields: undefined,
      replyOptions: undefined,
      clarification: undefined,
    }),
    {
      message: 'hello',
      action: null,
      fields: [],
    },
  );
  assert.equal(screenReply('updated', screenReply('old')).message, 'updated');
  assert.equal(screenReply('open', { action: 0 }).action, 0);
});

test('one business clock for screen reads, with explicit evidence boundaries', async () => {
  const read = tool({
    kind: ToolKind.Read,
    description: 'Read',
    inputSchema: z.object({}),
    execute: () => 'ok',
  });
  const plan = await createAgent({
    model: provider,
    tools: { stock: read, details: read, guide: read },
    request: {
      ...base,
      timeZone: 'Asia/Tokyo',
      prepare: () => ({
        message: 'stock?',
        context: { credentials: 'secret' },
        calendar: { today: '2026-01-02' },
        data: { record: 42, events: ['opened'] },

        facts: { active: true },
        instructions: 'General.',
      }),
    },
  }).plan({});
  const common = { today: '2026-01-02', timeZone: 'Asia/Tokyo', events: ['opened'] };
  assert.deepEqual(plan.data, { ...common, record: 42, controls: [] });
  assert.deepEqual(plan.classification.context, { active: true });
  assert.ok(plan.instructions.endsWith('General.'));
  assert.ok(!JSON.stringify(plan).includes('secret'));
});

test('a configured clock preserves explicit field values', async () => {
  const stock = tool({
    kind: ToolKind.Read,
    description: 'Read',
    inputSchema: z.object({}),
    execute: () => 'ok',
  });
  const plan = await createAgent({
    model: provider,
    tools: { stock },
    request: {
      ...base,
      timeZone: 'Asia/Tokyo',

      prepare: () => ({ message: 'stock?', context: {}, data: { sku: 'A', today: 'display date' } }),
    },
  }).plan({});

  assert.equal(plan.data.sku, 'A');
  assert.equal(plan.data.today, 'display date');
});

test('standalone thanks use normal generation unless the host supplies a reply', async () => {
  for (const [locale, message] of [
    ['en-GB', 'Cheers'],
    ['en', 'Thanks'],
    ['ar', 'شكراً'],
  ]) {
    const plan = await createAgent({
      model: provider,
      tools: {},
      request: { ...base, prepare: () => ({ message, context: {}, locale }) },
    }).plan({});
    assert.equal(plan.constraints?.thanks, undefined);
  }
});

test('request defaults respect class settings and never infer sharing from transcript fields', async () => {
  const events = [{ turn: 0, event: 'UI private', credential: 'never' }];
  class Config {
    schema = base.schema;

    transcript = { read: () => ({ latest: 'Q', history: [], screenEvents: events, events }) };
    instructions = 'Default';

    prepare() {
      return {
        context: {},
        acknowledgement: 'Cu plăcere!',
        selection: { kind: 'invoice', instructions: 'Selected' },
      };
    }
  }
  const tools = {
    hidden: tool({
      kind: ToolKind.Read,
      description: 'Hidden',
      enabled: false,
      inputSchema: z.object({}),
      execute: () => 'bad',
    }),
  };
  const settings = new Config();
  const plan = await createAgent({ model: provider, tools, request: settings }).plan({});
  assert.ok(!JSON.stringify(plan).includes('UI private'));
  assert.ok(!plan.tools.some(t => t.name === 'hidden'));
  assert.ok(plan.instructions.endsWith('Default\nSelected'));
  assert.deepEqual(plan.constraints.thanks.reply, { fields: [], action: null, message: 'Cu plăcere!' });
  settings.transcript.shareEvents = true;
  const visible = await createAgent({ model: provider, tools, request: settings }).plan({});
  assert.deepEqual(visible.data.screenEvents, [{ turn: 0, event: 'UI private' }]);
  assert.ok(!JSON.stringify(visible.classification).includes('UI private'));
});

test('localized fallback and choice schema only accept known replies and bounded positions', async () => {
  const { localizedConstraints } = await import('@agent-inside/core/structured');
  const { choiceSelections, readTurn } = await import('@agent-inside/core/context/schema');
  const { nextCalendarDay } = await import('@agent-inside/core/tools');
  assert.equal(nextCalendarDay('2024-02-28'), '2024-02-29');
  assert.equal(nextCalendarDay('2026-12-31'), '2027-01-01');
  assert.equal(localizedConstraints({ help: { description: 'Help', en: 'Hello' } }, 'en').help.reply.message, 'Hello');
  assert.throws(() => localizedConstraints({ help: { description: 'Help' } }, 'fr'));
  assert.equal(readTurn.safeParse(-1).success, false);
  const choices = choiceSelections({ sku: z.string() }, { groups: 1, items: 3 });
  assert.deepEqual(choices.parse([{ sku: 'a', numbers: [3] }]), [{ sku: 'a', numbers: [3] }]);
  for (const numbers of [[], [0], [4], [1, 2, 3, 1]])
    assert.equal(choices.safeParse([{ sku: 'a', numbers }]).success, false);
});

test('reject duplicate observations before calling the host or a provider', async () => {
  const transcript = transcriptFormat({
    tags: { user: 'Q ', assistant: 'A ' },
    maxTextLength: 300,
    metadata: () => ({}),
    facts: row => row,
  });
  const agent = createAgent({
    model: provider,
    tools: {},
    request: {
      ...base,
      schema: z.object({
        messages: z.array(z.string()),
        observations: z.array(z.object({ turn: z.number() })),
      }),
      transcript,
      prepare() {
        assert.fail('ambiguous history');
      },
    },
  });
  const result = await agent.plan({
    messages: ['Q count', 'A 4', 'Q why'],
    observations: [{ turn: 1 }, { turn: 1 }],
  });
  assert.equal(result.status, 400);
  assert.equal((await result.json()).code, 'invalid_request');
});

test('inspect an authorized read without depending on routing or calling the provider', async () => {
  let calls = 0;
  const stock = tool({
    kind: ToolKind.Read,
    description: 'Available stock',
    inputSchema: z.strictObject({ sku: z.string() }),
    execute({ sku }, { context }) {
      calls++;
      return { message: context.label + sku };
    },
  });
  const agent = createAgent({
    model: provider,
    tools: { stock },
    request: {
      ...base,

      prepare: ({ active }) => ({ message: 'stock', context: active ? { label: 'our ' } : null }),
    },
  });
  const plan = await agent.plan({ active: true });
  assert.equal(await plan.read('stock', { sku: 2 }), undefined);
  assert.deepEqual(await plan.read('stock', { sku: 'red' }), { message: 'our red' });
  const denied = await agent.plan({ active: false });
  await assert.rejects(denied.read('stock', { sku: 'red' }), /Unavailable read/);
  assert.equal(calls, 1);
});

test('historical selection keeps revisions distinct from repeats and numbered choices', async () => {
  const { readSelection, choiceSelections } = await import('@agent-inside/core/context/schema');
  const { z } = await import('zod');
  const choices = choiceSelections({ list: z.string() }, { groups: 2, items: 4 });
  const schema = readSelection({ query: z.string() }, choices);
  assert.deepEqual(schema.parse({ query: 'new' }), { query: 'new', readTurn: null });
  assert.deepEqual(schema.parse({ readTurn: 0 }), { readTurn: 0 });
  assert.equal(schema.parse(null), null);
  assert.throws(() => schema.parse({ choiceSelections: [{ list: 'a', numbers: [1] }] }));
  assert.throws(() => schema.parse({ readTurn: 1, query: 'new', choiceSelections: [{ list: 'a', numbers: [1] }] }));
  assert.throws(() => readSelection({ readTurn: z.string() }, choices));
});

test('reject removed screen settings before loading a selection or exposing a tool', async () => {
  const prepare = () => ({ message: 'stock?', context: {} });
  for (const value of [{}, undefined, { stock: { routing: 'reference' } }]) {
    for (const request of [
      { ...base, prepare, policies: value },
      Object.assign(Object.create({ policies: value }), base, { prepare }),
    ])
      assert.throws(() => createAgent({ model: provider, tools: {}, request }), /policies/);
    for (const props of [{ lookup: value }, Object.create({ lookup: value })]) {
      const request = {
        ...base,
        prepare: () => Object.assign(props, prepare(), { selection: { kind: 'wine', load: assert.fail } }),
      };
      await assert.rejects(createAgent({ model: provider, tools: {}, request }).plan({}), /lookup/);
    }
  }
});

test('legacy reply selections never silently widen the fallback tool set', () => {
  for (const key of ['routes', 'branches']) {
    for (const tools of [[], {}]) {
      for (const replies of [{ [key]: [] }, Object.create({ [key]: undefined })])
        assert.throws(() => createAgent({ model: provider, tools, replies }), new RegExp(key));
    }
  }
});

test('retired screen settings cannot silently change access or disclosure', async () => {
  const prepare = () => ({ message: 'stock?', context: {} });
  for (const key of ['guard', 'onToolError', 'presentation', 'readInstructions', 'sharedData']) {
    const request = Object.assign(Object.create({ [key]: undefined }), base, { prepare });
    assert.throws(() => createAgent({ model: provider, tools: {}, request }), new RegExp(key));
    const agent = createAgent({
      model: provider,
      tools: {},
      request: {
        ...base,
        prepare: () => ({ ...prepare(), [key]: {}, selection: { kind: 'stock', load: assert.fail } }),
      },
    });
    await assert.rejects(agent.plan({}), new RegExp(key));
  }
});

test('screen drafts use only the validated output of a shared operation', async () => {
  const stock = tool({
    kind: ToolKind.Read,
    description: 'Check stock',
    inputSchema: z.object({ sku: z.string().trim() }),
    outputSchema: z.object({ count: z.number() }),
    execute: ({ sku }) => ({ count: sku.length, internal: 'private' }),
  });
  const agent = createAgent({
    model: provider,
    tools: { stock },
    request: { ...base, prepare: () => ({ message: 'stock?', context: {} }) },
  });
  const evidence = await (await agent.plan({})).read('stock', { sku: ' abc ' });
  const reply = await evidence.resolve(async (_, facts) => {
    assert.deepEqual(facts, { count: 3 });
    return 'Three';
  });
  assert.deepEqual(reply, { message: 'Three' });
});

for (const oversized of [false, true])
  test(
    oversized
      ? 'a screen never drafts from a partial page when validated evidence exceeds the limit'
      : 'a screen carries public turn data and instructions into the draft and its review',
    async () => {
      const prompts = [];
      let reads = 0;
      const model = workersProvider(
        {
          async run(_, body) {
            prompts.push(JSON.stringify(body));
            if (body.questions) {
              const choice = choice => ({ type: 'choice', choice, confidence: 1 });
              const answers = body.questions.difficulty
                ? { difficulty: choice('routine'), read: choice('stock') }
                : { review: choice('accept') };
              return { result: { answers, usage: { input_tokens: 3, output_tokens: 1 } } };
            }
            const name = body.tools.some(tool => tool.name === 'stock') ? 'stock' : 'answer_question';
            return {
              status: 'completed',
              output: [
                {
                  type: 'function_call',
                  name,
                  arguments: JSON.stringify(name === 'stock' ? {} : { message: '1 carton' }),
                },
              ],
              usage: { total_tokens: 5 },
            };
          },
        },
        'offline',
      );
      const stock = tool({
        kind: ToolKind.Read,
        description: 'Check stock',
        paginate: true,
        outputSchema: z.object({ items: z.array(z.string()) }),
        execute() {
          reads++;
          return { items: Array(oversized ? 2000 : 1).fill('public-item'), secret: 'private-canary' };
        },
      });
      const agent = createAgent({
        model,
        tools: { stock },
        request: {
          maxToolOutputBytes: 128,
          instructions: 'Preserve carton units',
          schema: z.object({}),
          prepare: () => ({
            message: 'Check stock',
            context: { secret: 'private-context' },
            data: { unit: 'carton-unit' },
          }),
        },
      });
      const response = await agent.run({});
      assert.equal(reads, 1);
      assert.doesNotMatch(prompts.join(''), /private-canary|private-context/);
      if (oversized) {
        assert.equal(response.errorCode, 'exhausted');
        assert.doesNotMatch(response.text, /1 carton/);
        assert.doesNotMatch(prompts.join(''), /public-item/);
      } else {
        assert.equal(response.text, '1 carton');
        const drafts = prompts.filter(prompt => prompt.includes('public-item'));
        assert.equal(drafts.length, 2);
        for (const prompt of drafts) {
          assert.match(prompt, /Preserve carton units/);
          assert.match(prompt, /carton-unit/);
        }
      }
    },
  );
