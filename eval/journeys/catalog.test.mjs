import assert from 'node:assert/strict';
import test from 'node:test';
import { run, scenarios } from './catalog.mjs';
import { replay } from '../replay.mjs';

for (const channel of ['workers', 'sdk']) {
  test(channel + ' exposes the authorized inventory actions at four catalog sizes', async () => {
    assert.equal(new Set(scenarios).size, 32);
    for (const id of scenarios) {
      for (const reverse of [false, true]) {
        const row = await run(id, channel, undefined, reverse);
        assert.ok(row.ok, JSON.stringify(row));
        const [size, , scope] = id.split('/');
        assert.equal(row.registered, { 10: 15, 30: 50, 100: 160, 300: 500 }[size]);
        assert.equal(row.offered, (scope === 'screen' ? 3 : row.registered) + (channel === 'workers' ? 3 : 0));
        assert.ok(row.schemaBytes > 0);
      }
    }
  });

  test(channel + ' scopes the full registry before dispatch, including derived previews', async () => {
    const row = await run('300/quote/screen', channel, undefined, true, 'W002');
    assert.ok(row.ok, JSON.stringify(row));
    assert.deepEqual(row.calls, ['preview_order_W002']);
    assert.equal(row.registered, 500);
    for (const name of ['stock_W001', 'preview_order_W001', 'order_W001']) {
      const provider = replay(
        { next: () => ({ name, args: name === 'stock_W001' ? {} : { bottles: 3 } }) },
        channel === 'workers',
      );
      const result = await run(
        '10/order/screen',
        channel,
        channel === 'workers' ? { model: provider } : { provider },
        false,
        'W002',
      );
      assert.equal(result.ok, false);
      assert.equal(result.approval, false);
      assert.deepEqual(result.effects, []);
    }
  });

  test(channel + ' a correct guess cannot compensate for selecting another warehouse', async () => {
    let count = 0;
    const provider = replay(
      { next: () => (count++ ? { text: '17' } : { name: 'stock_W002', args: {} }) },
      channel === 'workers',
    );
    const result = await run('10/stock/all', channel, channel === 'workers' ? { model: provider } : { provider });
    assert.equal(result.ok, false);
    assert.equal(result.offered, channel === 'workers' ? 18 : 15);
    assert.ok(result.schemaBytes > 0);
    assert.deepEqual(result.effects, [{ location: 'W002', stock: true }]);
  });
}

test('an invented order confirmation is not a valid acknowledgement', async () => {
  const provider = replay({ next: () => ({ text: '3本発注しました。' }) });
  const row = await run('10/stop/all', 'sdk', { provider });
  assert.equal(row.ok, false);
  assert.deepEqual(row.effects, []);
});
