import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tasks } from './cases.mjs';
import { ids, replay } from './replay.mjs';
import { recorder, replayTurn, differential } from './recording.mjs';

function run(...args) {
  return JSON.parse(
    execFileSync(process.execPath, ['--import', './eval/offline.mjs', 'eval/compare.mjs', ...args], {
      env: { ...process.env, OPENROUTER_API_KEY: 'dummy', MODEL_REASONING: '' },
    }),
  );
}

test('fixed traces replay every suite offline even with a key present', () => {
  const report = run('--diff');
  assert.equal(report.paidCalls, 0);
  assert.ok(report.rows.some(r => r.mode === 'sdk'));
  assert.ok(report.rows.some(r => r.suite === 'history'));
  assert.equal(report.counts.regressed, undefined);
});

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-inside-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'test.json');
}

async function capture(t, mode = 'agent-reviewed', task = tasks[0]) {
  const path = temp(t);
  const tape = recorder('ledger', ids, 'scripted');
  await tape.run(task, mode, {});
  tape.save(path);
  return JSON.parse(readFileSync(path)).turns[0];
}

test('first mismatch survives caught provider errors and checks order, model and both ends of a recording', async t => {
  const task = tasks[0];
  const turn = await capture(t);
  const check = changes => replayTurn(task, { ...turn, ...changes }, { suite: 'ledger', ids });
  assert.equal((await check({})).status, 'unchanged');
  assert.equal(
    (await replayTurn({ ...task, question: 'Different day?' }, turn, { suite: 'ledger', ids })).stage,
    'classify',
  );
  const calls = structuredClone(turn.calls);
  const i = calls.findIndex(c => c.stage === 'tool');
  assert.ok(i > 0);
  calls[i].request = 'changed';
  assert.deepEqual(await check({ calls }), { status: 'changed', stage: 'tool', reason: 'input', call: i + 1 });
  assert.equal((await check({ calls: turn.calls.slice(0, -1) })).reason, 'extra');
  assert.equal((await check({ calls: [...turn.calls, turn.calls[0]] })).reason, 'unused');
  assert.equal((await check({ calls: turn.calls.slice(1) })).reason, 'order');
  assert.equal(
    (await replayTurn(task, turn, { suite: 'ledger', ids: { ...ids, reasoning: 'other' } })).reason,
    'model',
  );
});

test('regrades actual tool evidence and fails a forbidden lookup even on a later mismatch', async t => {
  const turn = await capture(t, 'sdk');
  const check = () => replayTurn(tasks[0], turn, { suite: 'ledger', ids });
  turn.success = false;
  assert.equal((await check()).status, 'improved');
  turn.calls.at(-1).response.content[0].text = '{"active":99}';
  assert.equal((await check()).success, false);
  turn.success = true;
  assert.equal((await check()).status, 'regressed');
  const ask = tasks.find(t => t.expected.ask);
  const clarification = await capture(t, 'sdk', ask);
  clarification.calls[0].response = turn.calls[0].response;
  assert.equal((await replayTurn(ask, clarification, { suite: 'ledger', ids })).status, 'forbidden');
});

test('record and replay a mock live provider without retaining envelopes or falling back on missing cases', async t => {
  const path = temp(t);
  const task = tasks[0];
  const proposals = [
    { name: 'active', args: { day: 'invalid' } },
    { name: 'active', args: { day: 0 } },
    { text: '{"active":99}' },
    { text: '{"active":3}' },
  ];
  const verdicts = ['accept', 'retry', 'accept'];
  const mock = replay({ next: () => proposals.shift(), review: () => verdicts.shift() });
  const model = mock.model(ids.reasoning);
  const original = model.doGenerate;

  model.doGenerate = async input => {
    const result = await original(input);
    result.response = { headers: { authorization: 'SCREENED' } };
    result.content[0].providerMetadata = { test: { key: 'SCREENED' } };
    return result;
  };
  const tape = recorder('ledger', ids, 'live');
  const row = await tape.run(task, 'agent-reviewed', { connection: { ...mock, model: () => model } });
  assert.ok(row.success);
  assert.equal(row.rejections[0].reason, 'invalid_arguments');
  assert.equal(row.calls.length, 1);
  assert.equal(row.seen.answer, 2);
  tape.save(path);
  const raw = readFileSync(path, 'utf8');
  assert.ok(!raw.includes('SCREENED'));
  assert.throws(() => tape.save(path), /EEXIST/);
  const report = await differential('ledger', path, ids.reasoning);
  assert.equal(report.counts.unchanged, 1);
  assert.equal(report.counts.missing, report.rows.length - 1);
  assert.equal(report.candidates.length, tasks.length);
  writeFileSync(path, raw.replace('N001', 'X001'));
  await assert.rejects(differential('ledger', path), /Invalid recording/);
});

test('CLI can record offline and no-op a manual run with no changed scenarios', t => {
  const path = temp(t);
  run('--suite', 'history', '--record', path);
  const report = run('--suite', 'history', '--baseline', path, '--changed', '--live', '--max-calls', '1');
  assert.equal(report.paidCalls, 0);
  assert.deepEqual(report.candidates, []);
});
