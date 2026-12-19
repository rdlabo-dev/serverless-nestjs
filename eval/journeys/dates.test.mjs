import assert from 'node:assert/strict';
import test from 'node:test';
import fixtures from '../../test/fixtures/tool-contract/dates.v1.json' with { type: 'json' };
import { replay } from '../replay.mjs';
import { runDates } from './dates.mjs';

test('reservation reads and responses go through review on the same thread', async () => {
  for (const scenario of fixtures) {
    for (const row of await runDates(scenario)) {
      assert.ok(row.exact, scenario.id);
      assert.equal(row.reviews.length, row.reads.length + 1);
      assert.notEqual(row.completed, false);
    }
  }
});

test('a reviewer can reject the wrong date before lookup and check the replacement', async () => {
  const scenario = fixtures.find(item => item.id === 'tomorrow');
  const steps = [
    { name: 'reservations', args: { date: '2026-12-19' } },
    { name: 'reservations', args: { date: '2026-12-20' } },
    { text: '15' },
  ];
  const reviews = [];
  const model = replay(
    {
      next: () => steps.shift(),
      review(proposal, input) {
        reviews.push(input.state);
        return reviews.length === 1 ? 'retry' : 'accept';
      },
    },
    true,
  );
  const [row] = await runDates({ ...scenario, turns: scenario.turns.slice(0, 1) }, model);
  assert.deepEqual(row.reads, [{ args: { date: '2026-12-20' }, result: 15 }]);
  assert.equal(row.completed, true);
  assert.equal(reviews.length, 3);
  assert.ok(JSON.stringify(reviews[0]).includes('Business date: 2026-12-19'));
});

test('review presents prior observations before the latest correction and proposal', async () => {
  const scenario = fixtures.find(item => item.id === 'tomorrow');
  const steps = [
    { name: 'reservations', args: { date: '2026-12-20' } },
    { text: '15' },
    { name: 'reservations', args: { date: '2026-12-19' } },
    { text: '14' },
  ];
  const reviews = [];
  const model = replay(
    {
      next: () => steps.shift(),
      review(_, { state }) {
        reviews.push(JSON.stringify(state));
        return 'accept';
      },
    },
    true,
  );
  await runDates(scenario, model);
  const answer = JSON.parse(reviews.at(-1));
  assert.deepEqual(JSON.parse(answer.observations.at(-1).content).evidence, [
    { name: 'reservations', args: { date: '2026-12-19' }, result: 14 },
  ]);
  const [original, correction] = scenario.turns.map(([question]) => question);
  assert.equal(reviews.length, 4);
  for (const input of reviews.slice(2)) {
    const current = input.indexOf(correction);
    assert.ok(input.includes(original) && input.indexOf(original) < current);
    assert.ok(current < input.indexOf('"proposal"'));
  }
});

test('conflicting venue dates never become candidate lookup arguments in model context', async () => {
  const scenario = fixtures.find(item => item.id === 'conflict');
  const inputs = [];
  const model = replay(
    {
      next(input) {
        inputs.push(input);
        return { text: 'Which date?' };
      },
      review(_, input) {
        inputs.push(input);
        return 'accept';
      },
    },
    true,
  );
  await runDates(scenario, model);
  assert.equal(inputs.length, 2);
  for (const input of inputs) {
    const context = JSON.stringify(input);
    assert.ok(context.includes('Business date unavailable'));
    assert.ok(!scenario.dates.some(day => context.includes(day)));
  }
});
