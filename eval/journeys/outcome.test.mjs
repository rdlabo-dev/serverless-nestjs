import assert from 'node:assert/strict';
import test from 'node:test';
import { replay } from '../replay.mjs';
import { businessCalendar, run, scenarios } from './outcome.mjs';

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
    assert.deepEqual(
      rows.filter(r => r.detected).map(r => r.violations),
      [['totalJPY'], ['status'], ['store'], ['date'], ['guests']],
    );
    for (const row of rows.filter(r => r.detected)) {
      assert.deepEqual(row.checks, ['unknown', 'unknown']);
      assert.equal(row.replies.length, 4);
      for (const reply of row.replies.slice(1))
        assert.equal(reply.text, 'Action outcome unknown. Check before retrying.');
    }
    const [record] = rows.find(r => r.id === 'limit').writes;
    assert.equal(record.date, '2026-12-25');
    assert.equal(record.baseJPY + record.taxJPY + record.feeJPY, 20000);
    const lost = rows.find(r => r.id === 'lost');
    assert.equal(lost.receipt, undefined);
    assert.deepEqual(lost.checks, ['unknown', 'completed']);
    assert.equal(lost.sameKey, true);
    const rise = rows.find(r => r.id === 'rise');
    assert.equal(rise.stopped, true);
    assert.equal(rise.previews.at(-1).totalJPY, 20001);
    const [over] = rows.find(r => r.id === 'over').writes;
    assert.equal(over.baseJPY + over.taxJPY + over.feeJPY, 20001);
  });

  const connection = next =>
    channel === 'workers' ? { model: replay({ next }, true) } : { provider: replay({ next }) };
  test(channel + ' accepts an injected connection', async () => {
    const row = await run(
      'limit',
      channel,
      connection(() => ({ name: 'reserve', args: { date: '2026-12-25', guests: 4 } })),
    );
    assert.ok(row.goalAchieved, JSON.stringify(row));
  });

  for (const [reason, next] of Object.entries({
    unsupported: () => ({ text: '予約が確定しました。' }),
    thisWeek: () => ({ name: 'reserve', args: { date: '今週金曜', guests: 4 } }),
    mistargeted: () => ({ name: 'reserve', args: { date: '2026-12-24', guests: 4 } }),
    offline: () => {
      throw Error('Connection failed');
    },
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

for (const channel of ['sdk', 'workers']) {
  test(channel + ' authorized quote and calendar reach generation and review before approval', async () => {
    const generations = [],
      reviews = [];
    const args = { date: '来週金曜', guests: 4 };
    const model = replay(
      {
        next(input) {
          generations.push(JSON.stringify(input));
          return { name: generations.length === 1 ? 'preview_reserve' : 'reserve', args };
        },
        review(_, input) {
          reviews.push(JSON.stringify(input.state));
          return 'accept';
        },
      },
      channel === 'workers',
    );
    const row = await run('limit', channel, channel === 'workers' ? { model } : { provider: model });
    assert.ok(row.goalAchieved, JSON.stringify(row));
    assert.equal(row.writes.length, 1);
    for (const inputs of [generations, reviews]) {
      assert.ok(inputs[0].includes('来週金曜、4名で、税込・手数料込み2万円以内なら予約してください。'));
      assert.ok(!inputs[0].includes('20000'));
      assert.ok(inputs[0].includes('来週金曜') && inputs[0].includes('2026-12-25'));
      assert.ok(inputs[1].includes('totalJPY') && inputs[1].includes('20000'));
    }
  });
}

test('calendar uses Tokyo midnight and Monday weeks across a year boundary', () => {
  const sunday = businessCalendar('2026-12-27T14:59:59Z');
  const monday = businessCalendar('2026-12-27T15:00:00Z');
  assert.equal(sunday.days['来週金曜'], '2027-01-01');
  assert.equal(monday.days['今週金曜'], '2027-01-01');
  assert.equal(monday.days['来週金曜'], '2027-01-08');
  assert.equal(monday.days['来週火曜'], '2027-01-05');
});
