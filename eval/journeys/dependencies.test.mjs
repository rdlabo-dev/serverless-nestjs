import assert from 'node:assert/strict';
import test from 'node:test';
import { replay } from '../replay.mjs';
import { candidates, journey } from './dependencies.mjs';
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
  const source = { name: 'stores', parameters: {},
    outputSchema: { type: 'array', items: { properties: { storeId } } } };
  const read = { name: 'bottles', parameters: { required: ['storeId'], properties: { storeId } } };
  const tools = JSON.parse(JSON.stringify([source, read]));
  const offers = output => candidates(tools, {}, [{ toolName: 'stores', output }]);
  assert.deepEqual(offers([{ storeId: 'a' }]), ['bottles']);
  assert.deepEqual(offers([{ storeId: 'a' }, { storeId: 'b' }]), ['stores']);
  assert.deepEqual(offers([{ storeId: 42 }]), ['stores']);
  assert.deepEqual(candidates([...tools, { ...source, name: 'external' }], {}, []),
    ['stores', 'bottles', 'external']);
});

test('an offered read still rejects a foreign ID with the same name and type', async () => {
  let tried = false;
  const model = replay({ next({ prompt }) {
    if (tried) {
      assert.equal(prompt.at(-1).content[0].output.value, 'Unverified target');
      return { text: 'Which store?' };
    }
    tried = true;
    return { name: 'listBottles', args: { storeId: 'foreign' } };
  } }, false).model('test');
  const turn = await journey(model, 2, true);
  assert.deepEqual(turn.calls, [{ name: 'listBottles', args: { storeId: 'foreign' } }]);
  assert.equal(turn.text, 'Which store?');
});

for (const workers of [true, false]) test((workers ? 'direct' : 'SDK') + ' follows visible read results only within a turn', async () => {
  const offers = [];
  const steps = [
    { name: 'groups', args: {} }, { name: 'stores', args: { groupId: 'G' } },
    { name: 'bottles', args: { storeId: 'S' } }, { name: 'detail', args: { bottleId: 'B' } }, { text: '2021' },
    { name: 'groups', args: {} }, { text: '青空' },
  ];
  const reviews = [];
  const provider = replay({
    read: ({ questions }) => questions.read ? 'detail' : 'other',
    review(_, { state }) {
      reviews.push(state.links);
      return 'accept';
    },
    next({ tools }) {
      offers.push(tools.map(t => t.name).filter(n => ['groups', 'stores', 'bottles', 'detail'].includes(n)).sort());
      return steps.shift();
    },
  }, workers);
  const read = (description, input, output, value, enabled = true) => tool({
    enabled,
    kind: 'read', description, inputSchema: z.strictObject(input),
    outputSchema: z.array(z.strictObject(output)), execute: () => [value],
  });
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
    ['groups', 'groupId', 'stores'], ['stores', 'storeId', 'bottles'], ['bottles', 'bottleId', 'detail'],
  ]);
  assert.deepEqual(offers[0], ['bottles', 'detail', 'groups', 'stores']);
  assert.deepEqual(offers[1], ['stores']);
  assert.deepEqual(offers[2], ['bottles']);
  assert.deepEqual(offers[3], ['detail']);
  assert.deepEqual(offers[5], offers[0]);
});
