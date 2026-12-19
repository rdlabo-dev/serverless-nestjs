import assert from 'node:assert/strict';
import test from 'node:test';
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
