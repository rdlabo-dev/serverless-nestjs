import assert from 'node:assert/strict';
import test from 'node:test';
import { replay } from '../replay.mjs';
import { candidates, journey } from './dependencies.mjs';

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
