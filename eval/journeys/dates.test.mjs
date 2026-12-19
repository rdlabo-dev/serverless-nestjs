import assert from 'node:assert/strict';
import test from 'node:test';
import { replay } from '../replay.mjs';
import fixtures from '../../test/fixtures/tool-contract/dates.v1.json' with { type: 'json' };
import { runDates, scripted } from './dates.mjs';

test('bound date proposals reach the lookup as the intended ISO dates', async () => {
  for (const scenario of fixtures) {
    const rows = [];
    await runDates(scripted(scenario, 'bound'), scenario, 'bound', row => rows.push(row));
    assert.deepEqual(
      rows.flatMap(row => row.reads.map(read => read.args)),
      scenario.turns.map(turn => turn[1]).filter(Boolean),
      scenario.id,
    );
  }
});

test('a correct count after a wrong read still fails the journey', async () => {
  const steps = [
    { name: 'reservations', args: { date: 'today' } },
    { name: 'reservations', args: { date: 'tomorrow' } },
    { text: '15' },
  ];
  const model = replay({ next: () => steps.shift() }).model('routine');
  const scenario = fixtures.find(item => item.id === 'tomorrow');
  await runDates(model, { ...scenario, turns: scenario.turns.slice(0, 1) }, 'bound', row => {
    assert.equal(row.reads[1].result, 15);
    assert.equal(row.wrongReads, 1);
    assert.equal(row.extraCalls, 1);
    assert.equal(row.completed, false);
  });
});

test('only authorized date tools with a trusted anchor offer relative input', async () => {
  for (const [id, mode, relative] of [
    ['tomorrow', 'context', false],
    ['tomorrow', 'bound', true],
    ['conflict', 'bound', false],
    ['missing', 'bound', false],
    ['hidden', 'bound', false],
  ]) {
    const scenario = fixtures.find(item => item.id === id);
    const model = replay({
      next({ tools, prompt }) {
        assert.equal(JSON.stringify(tools ?? []).includes('tomorrow'), relative);
        if (id === 'hidden') {
          assert.equal(tools?.length ?? 0, 0);
          assert.ok(!JSON.stringify(prompt).includes(scenario.today));
        }
        return { text: 'Which date?' };
      },
    }).model('routine');
    await runDates(model, scenario, mode, row => assert.equal(row.completed, row.exact ? null : false));
  }
});
