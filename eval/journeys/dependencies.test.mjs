import assert from 'node:assert/strict';
import signatures from '../../test/fixtures/tool-contract/read-signatures.json' with { type: 'json' };
import test from 'node:test';
import { replay } from '../replay.mjs';
import { candidates, compareStart, journey } from './dependencies.mjs';
import { createAgent, tool } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { z } from 'zod';

test('the available entry point follows the selected record without any tool calls', async () => {
  const model = replay({ next: () => ({ text: 'Which wine?' }) }, false).model('test');
  const starts = [['listGroups'], ['listStores'], ['listBottles', 'listStaff', 'listSales'], ['getBottle']];
  for (const [i, expected] of starts.entries()) {
    const turn = await journey(model, i, true);
    assert.deepEqual(turn.offers, [expected]);
    assert.deepEqual(turn.calls, []);
  }
});

test('JSON field hints require a unique matching source and never pick the first store', () => {
  const storeId = { type: 'string' };
  const source = {
    name: 'stores',
    parameters: {},
    outputSchema: { type: 'array', items: { properties: { storeId } } },
  };
  const read = { name: 'bottles', parameters: { required: ['storeId'], properties: { storeId } } };
  const tools = JSON.parse(JSON.stringify([source, read]));
  const offers = output => candidates(tools, {}, [{ toolName: 'stores', output }]);
  assert.deepEqual(offers([{ storeId: 'a' }]), ['bottles']);
  assert.deepEqual(offers([{ storeId: 'a' }, { storeId: 'b' }]), ['stores']);
  assert.deepEqual(offers([{ storeId: 42 }]), ['stores']);
  assert.deepEqual(candidates([...tools, { ...source, name: 'external' }], {}, []), ['stores', 'bottles', 'external']);
});

test('an offered read still rejects a foreign ID with the same name and type', async () => {
  let tried = false;
  const model = replay(
    {
      next({ prompt }) {
        if (tried) {
          assert.equal(prompt.at(-1).content[0].output.value, 'Unverified target');
          return { text: 'Which store?' };
        }
        tried = true;
        return { name: 'listBottles', args: { storeId: 'foreign' } };
      },
    },
    false,
  ).model('test');
  const turn = await journey(model, 2, true);
  assert.deepEqual(turn.calls, [{ name: 'listBottles', args: { storeId: 'foreign' } }]);
  assert.equal(turn.text, 'Which store?');
});

for (const workers of [true, false])
  test(
    (workers ? 'direct' : 'SDK') + ' shows authorized signatures to review without restricting the next read',
    async () => {
      const offers = [];
      const steps = [
        { name: 'groups', args: {} },
        { name: 'stores', args: { groupId: 'G' } },
        { name: 'bottles', args: { storeId: 'S' } },
        { name: 'detail', args: { bottleId: 'B' } },
        { text: '2021' },
        { name: 'groups', args: {} },
        { text: '青空' },
      ];
      const reviews = [];
      const provider = replay(
        {
          read: ({ questions }) => (questions.read ? 'detail' : 'other'),
          review(_, { state }) {
            reviews.push(state.tools);
            return 'accept';
          },
          next({ tools }) {
            offers.push(
              tools
                .map(t => t.name)
                .filter(n => ['groups', 'stores', 'bottles', 'detail'].includes(n))
                .sort(),
            );
            return steps.shift();
          },
        },
        workers,
      );
      function read(description, input, output, value, enabled = true) {
        return tool({
          enabled,
          kind: 'read',
          description,
          inputSchema: z.strictObject(input),
          outputSchema: z.array(z.strictObject(output)),
          execute: () => [value],
        });
      }
      const tools = {
        privateDirectory: read('Restricted', { groupId: z.string() }, { secret: z.string() }, {}, false),
        groups: read('Groups', {}, { groupId: z.string() }, { groupId: 'G' }),
        stores: read('Stores', { groupId: z.string() }, { storeId: z.string() }, { storeId: 'S' }),
        bottles: read('Wines', { storeId: z.string() }, { bottleId: z.string() }, { bottleId: 'B' }),
        detail: read('Detail', { bottleId: z.string() }, { vintage: z.number() }, { vintage: 2021 }),
      };
      const thread = createAgent({ model: workers ? provider : aiSdk(provider), tools }).startThread();
      const context = { storeId: 'private' };
      assert.equal((await thread.run('List wines', { context })).text, '2021');
      assert.equal((await thread.run('List groups instead', { context })).text, '青空');
      assert.deepEqual(reviews[0], [
        'groups() -> { groupId }[]',
        'stores(groupId) -> { storeId }[]',
        'bottles(storeId) -> { bottleId }[]',
        'detail(bottleId) -> { vintage }[]',
      ]);
      assert.deepEqual(offers[0], ['bottles', 'detail', 'groups', 'stores']);
      for (const offer of offers.slice(1)) assert.deepEqual(offer, offers[0]);
    },
  );

for (const direct of [true, false])
  test((direct ? 'direct' : 'SDK') + ' keeps the original offer without a confident goal', async () => {
    const offers = [];
    const provider = replay(
      {
        next({ tools }) {
          offers.push(tools.map(t => t.name).filter(name => Object.hasOwn(reads, name)));
          return { text: 'Which wine?' };
        },
      },
      direct,
    );
    function read(input, output) {
      return tool({
        kind: 'read',
        description: 'Read a record',
        inputSchema: z.strictObject(input),
        outputSchema: z.array(z.strictObject(output)),
        execute: () => assert.fail('unexpected read'),
      });
    }
    const reads = {
      detail: read({ bottleId: z.string() }, { price: z.number() }),
      bottles: read({ storeId: z.string() }, { bottleId: z.string() }),
      stores: read({ groupId: z.string() }, { storeId: z.string() }),
      groups: read({}, { groupId: z.string() }),
    };
    const agent = createAgent({ model: direct ? provider : aiSdk(provider), tools: reads });
    for (const ephemeral of [{}, { groupId: 'G' }, { storeId: 'S' }, { bottleId: 'B' }, { storeId: 1 }])
      await agent.run('Which wine?', { ephemeral, context: { bottleId: 'private' } });
    assert.deepEqual(offers, Array(5).fill(Object.keys(reads)));
  });

test('a store ID connects sibling reads but cannot override the host scope', async () => {
  for (const variant of ['C', 'D']) {
    const offers = [];
    const steps = [
      { name: 'listGroups', args: {} },
      { name: 'listStores', args: { groupId: 'G73' } },
      { name: 'listSales', args: { storeId: 'S26' } },
    ];
    const provider = replay(
      {
        read: 'other',
        next({ tools }) {
          offers.push(tools.map(t => t.name));
          return steps.shift() ?? { text: 'Stop' };
        },
      },
      false,
    );
    const turn = await compareStart(provider, 0, variant);
    assert.deepEqual(offers[2].sort(), offers[0].sort());
    assert.equal(
      turn.calls.some(c => c.name === 'listSales'),
      variant === 'C',
    );
  }
});

for (const direct of [true, false])
  test((direct ? 'direct' : 'SDK') + ' preserves classified reads alongside writes', async () => {
    let writes = 0,
      reads = 0;
    const provider = replay(
      {
        read: ({ questions }) => (questions.read ? 'groups' : 'other'),
        next({ tools }) {
          if (reads) return { text: 'G' };
          return { name: tools.some(t => t.name === 'remove') ? 'remove' : 'groups', args: {} };
        },
      },
      direct,
    );
    const tools = {
      groups: tool({
        kind: 'read',
        description: 'List groups',
        inputSchema: z.strictObject({}),
        outputSchema: z.object({ groupId: z.string() }),
        execute() {
          reads++;
          return { groupId: 'G' };
        },
      }),
      stores: tool({
        kind: 'read',
        description: 'List stores',
        inputSchema: z.strictObject({ groupId: z.string() }),
        execute: () => [],
      }),
      remove: tool({
        kind: 'action',
        approval: 'not_required',
        description: 'Remove group',
        inputSchema: z.strictObject({}),
        execute() {
          writes++;
          return 'Removed';
        },
      }),
    };
    await createAgent({ model: direct ? provider : aiSdk(provider), tools }).run(
      'List groups. Do not remove anything.',
    );
    assert.deepEqual({ writes, reads }, { writes: 0, reads: 1 });
  });

test('a hidden producer cannot increase the SDK generation budget', async () => {
  let count = 0;
  const provider = replay(
    { next: () => (++count <= 4 ? { name: 'record', args: { value: String(count) } } : { text: 'done' }) },
    false,
  );
  const tools = {
    hidden: tool({
      kind: 'read',
      enabled: false,
      description: 'Hidden',
      inputSchema: z.strictObject({}),
      outputSchema: z.object({ value: z.string() }),
      execute: () => assert.fail(),
    }),
    record: tool({
      kind: 'read',
      description: 'Get record',
      inputSchema: z.strictObject({ value: z.string() }),
      execute: ({ value }) => ({ value }),
    }),
  };
  await createAgent({ model: aiSdk(provider), tools }).run('Read records');
  assert.equal(count, 4);
});

for (const direct of [true, false])
  test((direct ? 'direct' : 'SDK') + ' summarizes fields without inferring their meaning', async () => {
    const offers = [],
      summaries = [];
    const provider = replay(
      {
        next({ tools }) {
          offers.push(tools.map(t => t.name));
          return offers.length === 1 ? { name: 'stores', args: {} } : { text: 'Which wine?' };
        },
        review(_, { state }) {
          summaries.push(state.tools);
          return 'accept';
        },
      },
      direct,
    );
    const field = z.string();
    function read(input) {
      return tool({
        kind: 'read',
        description: 'Search',
        inputSchema: z.strictObject(input),
        execute: () => assert.fail('unexpected read'),
      });
    }
    const tools = {
      stores: tool({
        kind: 'read',
        description: 'List stores',
        outputSchema: z.array(z.object({ storeId: field, name: field, id: field })),
        execute: () => [{ storeId: 'S', name: '中央店', id: '1' }],
      }),
      stock: tool({
        kind: 'read',
        description: 'Stock',
        inputSchema: z.object({ sku: field }),
        outputSchema: z.int(),
        execute: () => 1,
      }),
      tags: tool({ kind: 'read', description: 'Tags', outputSchema: z.array(field), execute: () => [] }),
      wines: read({ keyword: field, storeId: field, limit: z.number().optional() }),
      search: read({ name: field }),
      lookup: read({ id: field }),
    };
    await createAgent({ model: direct ? provider : aiSdk(provider), tools }).run('Search for a wine');
    assert.deepEqual(summaries[0], [...signatures, 'wines(keyword, storeId, limit)', 'search(name)', 'lookup(id)']);
    assert.deepEqual(offers[1].filter(t => Object.hasOwn(tools, t)).sort(), Object.keys(tools).sort());
  });

for (const direct of [true, false])
  test((direct ? 'direct' : 'SDK') + ' can repeat a filtered search for a comparison', async () => {
    const calls = [];
    const provider = replay(
      {
        next({ tools }) {
          if (calls.length === 2 || !tools.some(t => t.name === 'search')) return { text: 'Done' };
          return { name: 'search', args: { storeId: 'S', keyword: calls.length ? 'second' : 'first' } };
        },
      },
      direct,
    );
    const tools = {
      search: tool({
        kind: 'read',
        description: 'Search',
        inputSchema: z.strictObject({
          storeId: z.string(),
          keyword: z.string().optional(),
        }),
        outputSchema: z.array(z.object({ bottleId: z.string() })),
        execute({ keyword }) {
          calls.push(keyword);
          return [{ bottleId: String(calls.length) }];
        },
      }),
      detail: tool({
        kind: 'read',
        description: 'Detail',
        inputSchema: z.strictObject({ bottleId: z.string() }),
        execute: () => assert.fail(),
      }),
    };
    await createAgent({ model: direct ? provider : aiSdk(provider), tools }).run('Compare first and second');
    assert.deepEqual(calls, ['first', 'second']);
  });
