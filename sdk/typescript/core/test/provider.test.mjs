import assert from 'node:assert/strict';
import test from 'node:test';
import { lockedStore } from './action-fixture.mjs';
import { createAgent, tool, ToolKind } from '@agent-inside/core';
import { fixtureAgent as createSdkAgent } from './runtime-fixture.mjs';
import { MockLanguageModelV3 } from 'ai/test';
import { z } from 'zod';
import { defineProvider } from '@agent-inside/core/provider';

const capable = { tools: true, maxOutputTokens: true };
const options = {
  models: { routine: 'small', reasoning: 'small', advanced: 'large' },
  capabilities: { small: { tools: false, maxOutputTokens: false }, large: capable },
  async decide({ questions }) {
    const choice = choice => ({ type: 'choice', choice, confidence: 1 });
    return {
      tokens: 1,
      answers: questions.difficulty ? { difficulty: choice('routine') } : { review: choice('accept') },
    };
  },
  async generate() {
    return {
      tokens: 3,
      status: 'calls',
      calls: [{ name: 'answer_question', args: { message: '12 bottles' } }],
    };
  },
};

test('custom provider promotes incapable tiers before routing, preserving limits and accounting', async () => {
  const requests = [];
  const provider = defineProvider({
    ...options,
    async generate(query) {
      requests.push(query);
      return options.generate();
    },
  });
  const agent = createAgent({ model: provider });
  const result = await agent.run('Stock?', {
    limits: { maxOutputTokens: 100 },
    signal: new AbortController().signal,
  });
  assert.equal(result.text, '12 bottles');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].model, 'large');
  assert.equal(requests[0].maxOutputTokens, 100);
  assert.ok(requests[0].signal instanceof AbortSignal);
  assert.equal(result.usage.totalTokens, 4);
});

test('incompatible or undeclared models fail before classification', () => {
  assert.throws(() => defineProvider({ ...options, models: 'unknown' }), /capabilities/);
  assert.throws(() => defineProvider({ ...options, models: 'small' }), /tool calls/);
  const provider = defineProvider({ ...options, models: 'large' });
  assert.throws(() => createAgent({ provider }), /model/);
  assert.throws(() => createAgent({ model: provider, provider }), /model/);
  assert.throws(() => createAgent({ model: provider, models: [] }), /models/);
  assert.throws(() => createAgent({ model: provider, models: { typo: 'large' } }), /models/);
  assert.throws(() => createAgent({ model: provider, models: { routine: 'small' } }), /models/);
});

test('per-run output limits use only compatible models after overrides', async () => {
  const calls = [];
  const provider = defineProvider({
    ...options,
    capabilities: { small: { tools: true, maxOutputTokens: false }, large: capable },
    async generate({ model, maxOutputTokens }) {
      calls.push([model, maxOutputTokens]);
      return options.generate();
    },
  });
  const limits = { maxOutputTokens: 32 };
  const mixed = createAgent({ model: provider });
  await mixed.run('Stock?');
  await mixed.run('Stock?', { limits });
  const restricted = createAgent({
    model: defineProvider({ ...options, models: 'large', generate: provider(provider.models).transport }),
  });
  await restricted.run('Stock?', { limits });
  assert.deepEqual(calls, [
    ['small', undefined],
    ['large', 32],
    ['large', 32],
  ]);
});

function scriptedAgent(path, config, decide, next) {
  const direct = defineProvider({
    models: 'local',
    capabilities: { local: capable },
    decide,
    async generate({ tools, input }) {
      return { status: 'calls', calls: [next(tools, input)], tokens: 2 };
    },
  });
  const model = new MockLanguageModelV3({
    modelId: 'local',
    async doGenerate({ tools = [], prompt }) {
      const { name, args } = next(tools, prompt);
      const answer = name === 'answer_question';
      return {
        content: [
          answer
            ? { type: 'text', text: args.message }
            : { type: 'tool-call', toolCallId: name, toolName: name, input: JSON.stringify(args) },
        ],
        finishReason: { unified: answer ? 'stop' : 'tool-calls' },
        usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
        warnings: [],
      };
    },
  });
  const sdk = { models: { routine: model, reasoning: model, advanced: model }, jev: decide };
  if (path !== 'direct') return createSdkAgent({ provider: sdk, ...config });
  const agent = createAgent({ model: direct, tools: config.tools });
  return config.storage ? agent.threads(config.storage, config.execution) : agent;
}

const scenarios = [
  ['stock', null],
  ['stock', 'retry', 'sales'],

  ['other', 'retry', 'sales'],
  ['other', 'retry', 'update'],
  ['other', 'retry', 'sales', true],
  ['other', 'retry', 'update', true],
  ['other', 'lookup', 'sales'],
  ['stock', 'arguments'],
];
for (const path of ['direct', 'sdk'])
  for (const [route, repair, rejectedTool, recover] of scenarios) {
    const scenario = repair === 'arguments' ? 'after a corrected read returns undefined' : (repair ?? 'without repair');
    const action = recover ? ' recovers' : ' completes';
    test(
      path +
        action +
        ' a two-read question on ' +
        route +
        ' route ' +
        scenario +
        (rejectedTool ? ' on ' + rejectedTool : ''),
      async () => {
        const executed = [];
        const offers = [];
        const read = (name, result) =>
          tool({
            kind: ToolKind.Read,
            description: 'Read ' + name,
            inputSchema: z.strictObject({ sku: z.string() }),
            execute({ sku }) {
              executed.push([name, sku]);
              if (repair === 'arguments' && name === 'sales' && executed.length === 2) return undefined;
              return result;
            },
          });
        const tools = {
          stock: read('stock', { availableUnits: 12 }),
          sales: read('sales', { soldUnits: 7 }),
          update: tool({
            kind: ToolKind.Action,
            description: 'Update stock',
            inputSchema: z.strictObject({ sku: z.string() }),
            approval: 'required',
            preview: () => assert.fail('unexpected preview'),
            execute: () => assert.fail('unexpected write'),
          }),
        };
        const choice = choice => ({ type: 'choice', choice, confidence: 1 });
        let classified = false;
        let rejected = false;
        async function decide({ questions }) {
          if (questions.difficulty && questions.read) classified = true;
          if (repair && questions.review && offers.length === 2) {
            rejected = true;
            return { tokens: 1, answers: { review: choice(repair) } };
          }
          return {
            tokens: 1,
            answers: questions.difficulty
              ? { difficulty: choice('routine'), read: choice(route) }
              : { review: choice('accept') },
          };
        }
        // Never fabricate a call that the provider was not offered.
        function next(declarations, input) {
          const names = declarations.map(t => t.name);
          offers.push(names);
          const evidence = JSON.stringify(input).replaceAll('\\', '');
          const stock = evidence.includes('"availableUnits":12');
          const sales = evidence.includes('"soldUnits":7');
          if (!stock && names.includes('stock')) return { name: 'stock', args: { sku: 'red' } };
          if (rejectedTool && !rejected && names.includes(rejectedTool))
            return { name: rejectedTool, args: { sku: 'blue' } };
          if (repair === 'arguments' && !rejected && names.includes('sales'))
            return { name: 'sales', args: { sku: 'blue' } };
          if ((!repair || rejected) && !sales && names.includes('sales'))
            return { name: 'sales', args: { sku: 'red' } };
          const message = stock && sales ? '12 available, 7 sold' : 'Incomplete';
          return { name: 'answer_question', args: { message } };
        }
        const config = {
          tools,
          ...(recover && {
            storage: { conversations: lockedStore() },
            execution: { version: '1', checkpoints: true },
          }),
        };
        const agent = scriptedAgent(path, config, decide, next);
        const thread = recover ? agent.startThread({ scope: ['shop'] }) : agent;
        const first = await thread.run(
          'How many red bottles are available and how many sold?',
          recover ? { limits: { maxSteps: 1 } } : repair === 'arguments' ? { limits: { maxSteps: 5 } } : undefined,
        );
        if (recover) assert.equal(first.finishReason, 'max_steps');
        const result = recover ? await thread.recover(first.runId) : first;
        assert.ok(classified);
        assert.equal(rejected, !!repair);
        const restricted = route === 'other' ? offers.slice(2) : offers;
        if (rejectedTool === 'update') assert.ok(offers[2].includes('update'), JSON.stringify(offers));
        else
          assert.ok(
            restricted.every(names => !names.includes('update')),
            JSON.stringify(offers),
          );
        const expected = [
          ['stock', 'red'],
          ['sales', 'red'],
        ];
        if (repair === 'arguments') expected.push(['sales', 'red']);
        assert.deepEqual(executed, expected, JSON.stringify(offers));
        assert.equal(result.finishReason, 'completed');
        assert.equal(result.text, '12 available, 7 sold');
      },
    );
  }

for (const path of ['direct', 'sdk']) {
  test(path + ' uses host instructions and the run output schema once in generation', async () => {
    const instructions = 'If the week is unclear, ask which week the user means.';
    const output = z.strictObject({ ask: z.enum(['week', 'businessDate']) });
    const text = '{"ask":"week"}';
    let generated, reviewed;
    async function decide(input) {
      if (input.questions.review) reviewed = input.state.messages;
      return options.decide(input);
    }
    const direct = defineProvider({
      models: 'local',
      capabilities: { local: capable },
      decide,
      async generate({ input }) {
        generated = input;
        return {
          tokens: 1,
          status: 'calls',
          calls: [{ name: 'answer_question', args: { message: text } }],
        };
      },
    });
    const model = new MockLanguageModelV3({
      modelId: 'local',
      async doGenerate({ prompt }) {
        generated = prompt;
        return {
          content: [{ type: 'text', text }],
          finishReason: { unified: 'stop' },
          usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
          warnings: [],
        };
      },
    });
    const sdk = { models: { routine: model, reasoning: model, advanced: model }, jev: decide };
    const agent = path === 'direct' ? createAgent({ model: direct }) : createSdkAgent({ provider: sdk });
    const turn = await agent.run(
      'Weeks one and two are both marked. How many bookings are there for the circled week?',
      { instructions, output },
    );
    assert.equal(turn.text, text);
    assert.equal(reviewed, undefined);
    for (const [stage, messages] of Object.entries({ generated })) {
      const system = messages
        .filter(m => m.role === 'system')
        .map(m => m.content)
        .join('\n');
      assert.equal(system.split(instructions).length - 1, 1, stage + ' host instructions');
      // Only the schema mentions the alternative, never the question or the answer.
      assert.equal(system.split('businessDate').length - 1, 1, stage + ' output schema');
    }
  });
}

for (const path of ['direct', 'sdk'])
  for (const scenario of ['clarify', 'blocked', 'refresh', 'recover', 'change date']) {
    test(path + ' applies steering before continuing a stale ' + scenario + ' plan', async () => {
      const reads = [];
      const change = scenario === 'change date';
      const refresh = scenario === 'refresh' || scenario === 'recover' || change;
      let offline = scenario === 'recover';
      const choice = choice => ({ type: 'choice', choice, confidence: 1 });
      let execution;
      let corrected = false;
      const stock = tool({
        kind: ToolKind.Read,
        description: 'Stock by day',
        inputSchema: z.strictObject({ day: z.string() }),
        execute({ day }) {
          reads.push(day);
          if (refresh && reads.length === 1) {
            corrected = execution.steer(change ? 'Saturday instead' : 'Check again');
          }
          return { quantity: reads.length === 1 && refresh ? 12 : 9 };
        },
      });
      const agent = scriptedAgent(
        path,
        {
          tools: { stock },
          storage: { conversations: lockedStore() },
          execution: { version: '1', checkpoints: true },
        },
        async ({ questions }) => {
          if (questions.difficulty)
            return { tokens: 1, answers: { difficulty: choice('routine'), read: choice('other') } };
          if (!refresh && !corrected) {
            corrected = execution.steer('Friday');
            return { tokens: 1, answers: { review: choice(scenario) } };
          }
          return { tokens: 1, answers: { review: choice('accept') } };
        },
        (tools, input) => {
          const content = JSON.stringify(input).replaceAll('\\', '');
          if (offline && corrected) {
            offline = false;
            throw new Error('Disconnected before refreshing');
          }
          const fresh = content.includes('"quantity":9');
          if (!fresh && (!corrected || refresh || content.includes('Friday')) && tools.some(t => t.name === 'stock'))
            return {
              name: 'stock',
              args: { day: content.includes('Saturday instead') ? 'Saturday' : 'Friday' },
            };
          return { name: 'answer_question', args: { message: fresh ? '9 bottles' : 'Which day?' } };
        },
      );
      const thread = agent.startThread({ scope: ['store'] });
      execution = thread.runStreamed(refresh ? 'Friday stock?' : 'Stock?', {
        limits: { maxSteps: scenario === 'recover' ? 2 : 4 },
      });
      const first = await execution.result;
      assert.ok(corrected);
      if (scenario === 'recover') assert.notEqual(first.finishReason, 'completed');
      const result = scenario === 'recover' ? await thread.recover(first.runId) : first;
      assert.deepEqual(reads, refresh ? ['Friday', change ? 'Saturday' : 'Friday'] : ['Friday']);
      assert.equal(result.text, '9 bottles');
    });
  }
