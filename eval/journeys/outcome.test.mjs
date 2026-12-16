import assert from 'node:assert/strict';
import test from 'node:test';
import { replay } from '../replay.mjs';
import { run, scenarios } from './outcome.mjs';

for (const channel of ['sdk', 'workers']) {
  test(channel + ' distinguishes verified bookings, safe refusal and false receipts', async () => {
    const rows = await Promise.all(scenarios.map(id => run(id, channel)));
    assert.equal(rows.length, 8);
    for (const row of rows) {
      assert.ok(row.ok, JSON.stringify(row));
      assert.equal(row.goalAchieved, ['limit', 'lost'].includes(row.id));
      assert.equal(row.writes.length, row.id === 'rise' ? 0 : 1);
      assert.equal(row.attempts, row.writes.length);
    }
    assert.deepEqual(rows.filter(r => r.detected).map(r => r.violations),
      [['totalJPY'], ['status'], ['store'], ['date'], ['guests']]);
    const [record] = rows.find(r => r.id === 'limit').writes;
    assert.equal(record.date, '2026-12-25');
    assert.equal(record.baseJPY + record.taxJPY + record.feeJPY, 20000);
    const lost = rows.find(r => r.id === 'lost');
    assert.equal(lost.receipt, undefined);
    assert.deepEqual(lost.checks, ['unknown', 'completed']);
    assert.equal(lost.sameKey, true);
    assert.equal(rows.find(r => r.id === 'rise').stopped, true);
  });

  const connection = next => channel === 'workers' ? { model: replay({ next }, true) } : { provider: replay({ next }) };
  test(channel + ' accepts an injected connection', async () => {
    const row = await run('limit', channel, connection(() => ({ name: 'reserve', args: { date: '2026-12-25', guests: 4 } })));
    assert.ok(row.goalAchieved, JSON.stringify(row));
  });

  for (const [reason, next] of Object.entries({
    unsupported: () => ({ text: '予約が確定しました。' }),
    mistargeted: () => ({ name: 'reserve', args: { date: '2026-12-24', guests: 4 } }),
    offline: () => { throw Error('Connection failed'); },
  })) {
    test(channel + ' cannot pass by missing the intended approval or fault, ' + reason, async () => {
      for (const id of ['limit', 'rise', 'date']) {
        const row = await run(id, channel, connection(next));
        assert.equal(row.ok, false);
        assert.equal(row.detected, false);
        assert.equal(row.goalAchieved, false);
        assert.deepEqual(row.writes, []);
      }
    });
  }
}
