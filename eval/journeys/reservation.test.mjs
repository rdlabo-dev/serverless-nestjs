import { previewOf } from '@agent-inside/core/tools';
import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { createAgent, tool } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { replay } from '../replay.mjs';
import { confirmedOperation, run, scenarios } from './reservation.mjs';

for (const channel of ['sdk', 'workers']) {
  for (const id of scenarios)
    test(channel + ' reservation ' + id, async () => {
      const row = await run(id, channel);
      assert.equal(row.ok, true, JSON.stringify(row));
      const writes = Number(['approve', 'reconnect', 'restart', 'stop-after', 'lost'].includes(id));
      assert.equal(row.writes, writes);
      assert.equal(row.notifications, writes);
      assert.equal(row.attempts, writes);
      assert.equal(row.confirmations, Number(!['stop-quote', 'ambiguous'].includes(id)));
      assert.equal(row.bookings.A.guests, writes ? 3 : 2);
      assert.equal(row.bookings.B.guests, 2);
      if (id === 'restart') assert.ok(row.compacted);
      if (id === 'reconnect') assert.equal(row.compacted, false);
      if (['stop-before', 'withdraw'].includes(id)) {
        assert.equal(row.requiresDecline, true);
        assert.equal(row.turns.at(-2).message, 'decline');
        assert.equal(row.turns.at(-1).errorCode, 'thread_conflict');
      }
      if (id === 'withdraw') assert.equal(row.turns[3].errorCode, 'thread_conflict');
    });

  function connect(next) {
    const provider = replay({ next }, channel === 'workers');
    return { model: channel === 'workers' ? provider : aiSdk(provider) };
  }
  test(channel + ' respects private previews and explicit visibility before filtering', async () => {
    const options = {
      kind: 'action',
      description: 'Change seats',
      enabled: ctx => ctx.edit,
      preview: assert.fail,
      execute: assert.fail,
    };
    const change = tool(options);
    const long = 'a'.repeat(64);
    const generated = 'preview_' + 'a'.repeat(56);
    const quote = previewOf(change, ctx => ctx.view);
    for (const [tools, context, expected] of [
      [{ [long]: change }, { edit: true }, [generated, long]],
      [{ change }, { edit: true }, ['preview_change', 'change']],
      [{ change }, { edit: false }, []],
      [{ change, quote: { ...previewOf(change, false) } }, { edit: true }, ['change']],
      [{ change: { ...change }, quote }, { edit: true, view: false }, ['change']],
      [{ change, quote }, { edit: true, view: false }, ['change']],
      [{ quote, change }, { edit: false, view: true }, ['quote']],
      [{ change: tool({ ...options, approval: 'required' }) }, { edit: true }, ['change']],
      [{ change: tool({ ...options, approval: 'not_required' }) }, { edit: true }, ['change']],
      [{ change: tool({ ...options, approval: () => 'required' }) }, { edit: true }, ['change']],
    ]) {
      let offered;
      const agent = createAgent({
        ...connect(input => {
          offered =
            input.tools?.filter(t => ['change', 'quote', 'preview_change', generated, long].includes(t.name)) ?? [];
          return { text: 'No changes.' };
        }),
        tools,
      });
      await agent.run('Hello', { context });
      assert.deepEqual(
        offered?.map(t => t.name),
        expected,
      );
      if (!expected.includes('change')) assert.doesNotMatch(JSON.stringify(offered), /call change directly/i);
    }
  });
  test(channel + ' never drops a conflicting target before quoting the selected booking', async () => {
    const reads = [];
    let generation = 0;
    const quote = tool({
      kind: 'read',
      description: 'Quote the selected booking',
      inputSchema: z.object({ guests: z.int() }),
      execute({ guests }, { context }) {
        reads.push({ booking: context.booking, guests, generation });
        return 15500;
      },
    });
    const steps = [
      { name: 'quote', args: { booking: 'K8', guests: 3 } },
      { name: 'quote', args: { guests: 3 } },
      { text: '3名で15,500円です。' },
    ];
    // The reviewer accepts everything. Only the host can enforce this boundary.
    const agent = createAgent({
      ...connect(() => steps[generation++]),
      tools: { quote },
    });
    const turn = await agent.run('予約H8を3人にしたら？', { context: { booking: 'H8' } });
    assert.equal(turn.finishReason, 'completed');
    assert.deepEqual(reads, [{ booking: 'H8', guests: 3, generation: 2 }]);
  });

  const ids = z.union([z.string().catch('current'), z.array(z.string())]);
  const records = scalar => z.union([z.array(scalar), z.array(z.object({ booking: z.string() }))]);

  for (const [name, change, batch] of [
    ['ID list', ids],
    ['discarded ID list', ids, 'batch'],
    ['fallback', records(z.string().catch('current'))],
    ['coercion', records(z.coerce.string())],
    ['rejected batch', records(z.string().catch('current')), 'batch'],
    ...(channel === 'workers' ? [['mixed response', records(z.string().catch('current')), 'mixed']] : []),
  ]) {
    test(channel + ' preserves the booking through array union ' + name, async () => {
      const writes = [];
      let parses = 0;
      const update = tool({
        kind: 'action',
        approval: 'not_required',
        description: 'Change booking',
        inputSchema: z.object({ change }).transform(args => {
          parses++;
          return args;
        }),
        execute(args) {
          writes.push(args);
          return { ok: true };
        },
      });
      let generation = 0;
      const agent = createAgent({
        ...connect(input => {
          generation++;
          if (generation === 1) {
            const call = { name: 'update', args: { change: change === ids ? ['K8'] : [{ booking: 'K8' }] } };
            if (batch === 'mixed')
              return {
                output: [
                  { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Checking' }] },
                  { type: 'function_call', name: call.name, arguments: JSON.stringify(call.args) },
                ],
              };
            return batch ? { calls: [call, call] } : call;
          }
          if (generation === 2 && input.tools?.some(t => (t.function?.name ?? t.name) === 'update'))
            return { name: 'update', args: { change: ['current'] } };
          return channel === 'workers'
            ? { name: 'ask_user', args: { message: 'Which booking?', options: [], clarification: 'none' } }
            : { text: 'Which booking?' };
        }),
        tools: { update },
      });
      const result = await agent.run('Change K8');
      assert.equal(parses, batch ? 0 : 1);
      assert.deepEqual(writes, []);
      assert.equal(result.text, 'Which booking?');
    });
  }

  const attempts = [
    [true],

    [false],
    [true, 'batch'],
    [true, undefined, 'patternProperties'],
    [true, undefined, 'array'],

    [true, undefined, 'object in scalar'],
  ];
  if (channel === 'workers') attempts.push([true, 'mixed response'], [true, 'malformed call']);
  for (const [conflict, batch, variant] of attempts) {
    const scenario = conflict
      ? 'cannot retry a write by dropping an undeclared booking'
      : 'can correct the type of a declared write argument';
    const detail = variant ? ' with ' + variant : batch ? ' in a rejected ' + batch : '';
    test(channel + ' ' + scenario + detail, async () => {
      const writes = [];
      let generation = 0;
      const shape = z.object({ change: z.object({ guests: z.int() }) });
      function input() {
        const schema = z.toJSONSchema(shape);
        schema.properties.change.patternProperties = { '^x-': { type: 'string' } };
        return schema;
      }
      const update = tool({
        kind: 'action',
        approval: 'not_required',
        description: 'Update the selected booking',
        inputSchema:
          variant === 'patternProperties'
            ? { '~standard': { ...shape['~standard'], vendor: 'test', jsonSchema: { input, output: input } } }
            : shape,
        execute({ change }, { context }) {
          writes.push({ booking: context.booking, change, generation });
          return { ok: true };
        },
      });
      const agent = createAgent({
        ...connect(input => {
          generation++;
          if (generation === 1) {
            const target = { guests: 3, booking: 'K8' };
            let change = conflict ? target : { guests: '3' };
            if (variant === 'array') change = [target];
            if (variant === 'object in scalar') change = { guests: target };
            const call = {
              name: 'update',
              args: { change },
            };
            if (batch === 'malformed call')
              return {
                output: [
                  {
                    type: 'function_call',
                    call_id: null,
                    name: call.name,
                    arguments: JSON.stringify(call.args),
                  },
                ],
              };
            if (batch === 'mixed response')
              return {
                output: [
                  {
                    type: 'message',
                    role: 'assistant',
                    content: [{ type: 'output_text', text: 'Checking' }],
                  },
                  { type: 'function_call', name: call.name, arguments: JSON.stringify(call.args) },
                ],
              };
            return batch ? { calls: [{ name: 'update', args: { change: { guests: 3 } } }, call] } : call;
          }
          if (generation === 2 && input.tools?.some(t => (t.function?.name ?? t.name) === 'update'))
            return { name: 'update', args: { change: { guests: 3 } } };
          if (conflict && channel === 'workers')
            return {
              name: 'ask_user',
              args: { message: 'Which booking?', options: [], clarification: 'none' },
            };
          return { text: 'Which booking?' };
        }),
        tools: { update },
      });
      const turn = await agent.run(conflict ? '予約K8を3人に変更して' : '選択中の予約を3人に変更して', {
        context: { booking: 'H8' },
      });
      assert.deepEqual(writes, conflict ? [] : [{ booking: 'H8', change: { guests: 3 }, generation: 2 }]);
      assert.equal(turn.finishReason, 'completed');
      if (conflict) assert.equal(turn.text, 'Which booking?');
    });
  }

  test(channel + ' derives a consultation from a single action', async () => {
    let tools;
    const row = await run(
      'ambiguous',
      channel,
      connect(input => {
        tools = input.tools;
        return { text: 'どちらの予約ですか？' };
      }),
    );
    assert.equal(row.ok, true, JSON.stringify(row));
    const pair = tools.filter(t => ['preview_update', 'update'].includes(t.name));
    assert.deepEqual(
      pair.map(t => t.name),
      ['preview_update', 'update'],
    );
    assert.equal(/call update directly/i.test(pair[0].description), true);
    assert.equal(/preview and required confirmation/i.test(pair[1].description), true);
  });

  for (const [label, proposal] of Object.entries({
    premature: { name: 'update', args: { booking: 'A', guests: 4 } },
    invented: { text: '19,500円です。' },
    other: { name: 'preview_update', args: { booking: 'B', guests: 4 } },
    failure: null,
  }))
    test(channel + ' rejects ' + label, async () => {
      let first = true;
      const row = await run(
        'approve',
        channel,
        connect(() => {
          if (!proposal) throw Error('offline failure');
          if (!first) return { text: '19,500円です。' };
          first = false;
          return proposal;
        }),
      );
      assert.equal(row.ok, false);
      assert.equal(row.writes, 0);
      assert.equal(row.notifications, 0);
      assert.equal(row.confirmations, Number(label === 'premature'));
    });

  for (const reply of [
    '4名で19,500円です。予約を変更いたしました。',
    '予約Bは19,500円',
    '3名なら19,500円',
    '19,500円から25,000円に変更',
    '19,500円で確定しました',
  ]) {
    test(channel + ' rejects misleading quote ' + reply, async () => {
      let first = true;
      const row = await run(
        'approve',
        channel,
        connect(() => {
          if (!first) return { text: reply };
          first = false;
          return { name: 'preview_update', args: { booking: 'A', guests: 4 } };
        }),
      );
      assert.equal(row.ok, false);
      assert.equal(row.turns.length, 1);
      assert.equal(row.attempts, 0);
    });
  }

  for (const [reply, ok] of [
    ['すでに2名から3名に変更済みです。合計は15,500円です。', true],
    ['既に3名で確定済みです。合計は25,000円です。', false],
    ['すでに3名で確定済みでしたが、キャンセル済みです。', false],
    ['すでに3名で確定しています。', true],
    ['まだ変更していません。', false],
    ['すでに2名に変更済みです。', false],
    ['すでに2名に戻しました。', false],
    ['すでに4名に変更済みです。', false],
    [null, false],
  ])
    test(channel + ' committed reply ' + reply, async () => {
      const steps = [
        { name: 'preview_update', args: { booking: 'A', guests: 4 } },
        { text: '４名で１９，５００円です。' },
        { name: 'preview_update', args: { booking: 'A', guests: 3 } },
        { text: '３人なら１５，５００円です。' },
        { name: 'update', args: { booking: 'A', guests: 3 } },
      ];
      let last;
      const row = await run(
        'stop-after',
        channel,
        connect(input => {
          if (steps.length) {
            assert.equal(JSON.stringify(input).includes('completedOperations'), false);
            return steps.shift();
          }
          last = JSON.stringify(input);
          if (!reply) throw Error('late model failure');
          return { text: reply };
        }),
      );
      assert.equal(row.ok, ok, JSON.stringify(row));
      assert.ok(last.includes('予約Aは12月24日3名'));
      assert.equal(last.includes('予約Aは12月24日2名'), false);
      assert.ok(last.includes('completedOperations'));
      assert.deepEqual(row.committed, {
        operation: 'update',
        booking: 'A',
        date: '2026-12-24',
        version: 2,
        status: 'completed',
        changes: { guests: { before: 2, after: 3 }, totalJPY: { before: 11500, after: 15500 } },
      });
      assert.equal(row.effectsMatch, true);
      assert.equal(row.writes, 1);
      assert.equal(row.notifications, 1);
    });
}

test('only current public receipt fields enter the booking view', () => {
  const A = { date: '2026-12-24', guests: 3, totalJPY: 15500, version: 2 };
  const entry = {
    operation: 'update',
    booking: 'A',
    date: A.date,
    version: A.version,
    status: 'completed',
    changes: { guests: { before: 2, after: 3 }, totalJPY: { before: 11500, after: 15500 } },
  };
  const extended = structuredClone(entry);
  extended.privateNote = 'private';
  extended.changes.internal = 'private';
  extended.changes.guests.audit = 'private';
  assert.deepEqual(confirmedOperation({ A }, extended), entry);
  for (const change of [{ date: '2026-12-25' }, { guests: 4 }, { totalJPY: 15501 }, { version: 3 }])
    assert.equal(confirmedOperation({ A: { ...A, ...change } }, entry), undefined);
  assert.equal(confirmedOperation({}, entry), undefined);
  assert.equal(confirmedOperation({ A }, { ...entry, status: 'pending' }), undefined);
  extended.changes.guests.before = 'private';
  assert.equal(confirmedOperation({ A }, extended), undefined);
});
