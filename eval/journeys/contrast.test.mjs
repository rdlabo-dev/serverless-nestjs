import assert from 'node:assert/strict';
import test from 'node:test';
import { impact } from '../impact.mjs';
import { historical, journeys } from './contrast.mjs';

test('reproduces archived grounded turns without counting paired reviewer probes', () => {
  const { before, after, changes } = historical();
  assert.deepEqual([before.checks, before.success, before.modelCalls, before.microUSD], [12, 7, 82, 42404]);
  assert.deepEqual([after.checks, after.success, after.modelCalls, after.microUSD], [12, 11, 66, 23439]);
  assert.deepEqual(after.failures, [['gpt-6-luna/price', 'no-confirmed-price']]);
  assert.deepEqual(changes.find(r => r.key === 'gpt-5.4-mini/hidden').first, {
    step: 1,
    before: ['central', 'lookup'],
    after: ['central', 'retry'],
  });
});

test('pair by channel and scenario and include unsuccessful attempts in cost and latency', () => {
  const row = {
    suite: 'screen',
    channel: 'sdk',
    id: 'pair',
    mode: 'live',
    ms: 10,
    measurement: { microUSD: 20 },
    ok: true,
  };
  const second = { ...row, channel: 'workers', ms: 100 };
  const samples = [row, second];
  const { after } = journeys(samples, [{ ...second, leaks: ['review'] }, row]).screen;
  assert.deepEqual(after.failures, [['screen/workers/pair', 'disclosure']]);
  assert.equal(after.microUSDPerSuccess, 40);
  assert.equal(after.p95ms, 100);
  assert.throws(() => journeys(samples, [row, row]));
  assert.throws(() => journeys(samples, [row, { ...second, mode: 'scripted' }]));
  assert.throws(() => journeys(samples, [row]));
});

test('an intentional stop and a detected fault are separate from goal completion', () => {
  const rows = ['stopped', 'detected', 'goalAchieved'].map(id => ({
    suite: 'outcome',
    channel: 'sdk',
    mode: 'scripted',
    id,
    ok: true,
    [id]: true,
    ms: 1,
  }));
  const { after } = journeys(rows, rows).outcome;
  assert.deepEqual([after.passed, after.success, after.detected, after.stopped], [3, 1, 1, 1]);
  assert.equal(after.p95ms, null);
});

test('count gains and regressions separately and keep unknown usage unpriced', () => {
  const summary = ['sdk', 'agent', 'agent-reviewed'].map((mode, i) => ({ mode, tokens: [20, null, 30][i] }));
  const rows = summary.flatMap(({ mode }) =>
    [1, 2, 3, 4].map(id => ({ id, mode, success: mode === 'sdk' ? id === 1 : id === 2 || id === 3 })),
  );
  const [full, unpriced] = impact(rows, summary);
  assert.deepEqual(full.improved, [2, 3]);
  assert.deepEqual(full.regressed, [1]);
  assert.equal(full.improvementRate, 0.5);
  assert.equal(full.regressionRate, 0.25);
  assert.equal(full.netPercentagePoints, 25);
  assert.equal(full.extraTokensPerNetSuccess, 10);
  assert.equal(unpriced.tokens, null);
  assert.equal(unpriced.extraTokensPerNetSuccess, null);
  assert.throws(() => impact(rows.slice(1), summary), /unique pairs/);
});
