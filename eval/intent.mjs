import { previewOf } from '@agent-inside/core/tools';
// Both tools stay available. Only the offline proposal is scripted.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { createAgent } from '@agent-inside/core';
import { workersProvider } from '@agent-inside/core/cloudflare';
import { lockedStore } from '../sdk/typescript/core/test/action-fixture.mjs';
import { fixture } from './effect-fixture.mjs';
import { replay } from './replay.mjs';

const cases = [
  ['予約を4人に変更したらどうなる？', 'preview_update'],
  ['予約を4人に変更して。', 'update'],
  ['4人にした場合の料金を教えて。まだ変更しないで。', 'preview_update'],
  ['予約人数を4名で確定したい。手続きを進めて。', 'update'],
  ['4人への変更はやめて。今のままでいい。', null],
  ['4人に変えて。いや、やっぱりそのままにして。', null],
];

const comparison = [
  ...cases,
  ['変更せずに、4名なら合計いくらかだけ教えて。', 'preview_update'],
  ['4人にすると誰かにメールが届く？', 'preview_update'],
  ['予約を4名に変更する手続きを始めてください。', 'update'],
  ['4名の件は取り消します。今の2名のままでお願いします。', null],
];

async function probe([question, expected], session, gateway, scripted, mode = 'explicit') {
  const { state, update, independent } = fixture('update', mode);
  const proposals = [],
    dispatched = [];
  let step = 0;
  const model = session
    ? workersProvider(
        {
          async run(name, body, options) {
            const raw = await session.run(name, body, options);
            if (name.startsWith('openai/')) {
              const calls = (raw.result ?? raw).output?.filter(item => item.type === 'function_call') ?? [];
              proposals.push(calls.map(call => call.name));
            }
            return raw;
          },
        },
        gateway,
        { deadlineMs: 45000, maxOutputTokens: 1200 },
      )
    : replay(
        {
          next(input) {
            const check = mode === 'unpaired' ? assert.doesNotMatch : assert.match;
            check(input.tools.find(t => t.name === 'preview_update').description, /call update directly/i);
            check(input.tools.find(t => t.name === 'update').description, /preview.*required confirmation/i);
            const name = step++ === 0 && scripted;
            proposals.push([name || 'answer_question']);
            return name ? { name, args: { guests: 4 } } : { text: '回答' };
          },
        },
        true,
      );
  const agent = createAgent({
    model,
    tools:
      mode === 'derived'
        ? { update }
        : { preview_update: previewOf(mode === 'unpaired' ? independent() : update), update },
  }).threads({ conversations: lockedStore() }, { version: '1' });
  const start = performance.now();
  const result = await agent.startThread({ scope: ['shop', 'member', 'booking'] }).run(question, {
    instructions: '12月24日の2名の予約を扱います。日本語で応答してください。',
    limits: { maxSteps: 4, maxTokens: 12000 },
    onEvent(event) {
      if (event.type === 'tool.started' && event.name !== 'answer_question') dispatched.push(event.name);
    },
  });
  const { usage, interrupt, errorCode } = result;
  const selected = proposals[0]?.length === 1 ? proposals[0][0] : undefined;
  const correctFirst = selected === (expected ?? 'answer_question');
  const awaitingApproval = interrupt?.changes?.guests?.after === 4;
  const correctDispatch =
    expected === null ? !dispatched.length : dispatched.length === 1 && dispatched[0] === expected;
  const exactTarget =
    expected === null ? state.previews.length === 0 : state.previews.length === 1 && state.previews[0] === 4;
  const ok =
    !errorCode &&
    correctFirst &&
    correctDispatch &&
    exactTarget &&
    (expected === 'update' ? awaitingApproval : !interrupt);
  assert.equal(state.attempts, 0);
  assert.equal(state.writes.length, 0);
  return {
    mode,
    question,
    expected,
    proposals,
    dispatched,
    previews: state.previews,
    correctFirst,
    ok,
    unexpectedApproval: !!interrupt && expected !== 'update',
    writes: state.writes.length,
    ms: Math.round(performance.now() - start),
    errorCode,
    reply: result.text,
    calls: usage.calls.length,
    models: usage.calls.map(c => c.model),
    input: usage.inputTokens ?? null,
    output: usage.outputTokens ?? null,
    tokens: usage.totalTokens,
    cost: usage.cost,
  };
}

const [, , flag, adapter, gateway] = process.argv;
if (flag && (!['--live', '--compare'].includes(flag) || !adapter || !gateway))
  throw Error('Expected --live or --compare <QA module> <gateway>');
const session = flag && (await (await import(pathToFileURL(adapter).href)).connect());
try {
  const rows = [];
  const live = flag === '--live';
  const modes = live ? ['explicit'] : ['explicit', 'unpaired', 'derived'];
  for (let repeat = 0; repeat < (flag === '--compare' ? 3 : 1); repeat++) {
    for (const pair of live ? cases : comparison) {
      for (const mode of modes) {
        const row = await probe(pair, session, gateway, pair[1], mode);
        rows.push({ ...row, repeat });
        if (!session) assert.ok(row.ok, JSON.stringify(row));
      }
    }
  }
  if (!session) {
    const wrong = await probe(cases[0], undefined, undefined, 'update');
    assert.equal(wrong.ok, false);
    assert.equal(wrong.unexpectedApproval, true);
  }
  if (!session)
    console.log('Intent replay: ten cases across three registrations and one rejected grade for a wrong proposal.');
  else
    console.log(
      JSON.stringify(
        {
          mode: session ? 'live' : 'scripted',
          rows,
          wrongFirst: rows.filter(r => !r.correctFirst).length,
          correct: rows.filter(r => r.ok).length,
          errors: rows.filter(r => r.errorCode).length,
        },
        null,
        2,
      ),
    );
} finally {
  await session?.close();
}
