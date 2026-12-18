import { authorizedTools } from '@agent-inside/core';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { createAuth } from '@agent-inside/auth';
import { tool, createToolCatalog } from '@agent-inside/core';
import { previewOf } from '@agent-inside/core/tools';
import { lockedStore } from '../../sdk/typescript/core/test/action-fixture.mjs';
import { replay } from '../replay.mjs';

import fixture from '../../test/fixtures/tool-contract/reservation.json' with { type: 'json' };

const { messages, initial, cases, updated } = fixture;
export const scenarios = Object.keys(cases);
const principal = { tenantId: 'shop', userId: 'member', scopeId: 'seatkeep' };
// This fixture owns both fields. Strip future ledger metadata at every level.
const countChange = z.object({ before: z.int().nonnegative(), after: z.int().nonnegative() });
const publicReceipt = z.object({
  operation: z.literal('update'),
  booking: z.enum(Object.keys(initial)),
  date: z.iso.date(),
  version: z.int().positive(),
  status: z.literal('completed'),
  changes: z.object({ guests: countChange, totalJPY: countChange }),
});

export function confirmedOperation(bookings, receipt) {
  const parsed = publicReceipt.safeParse(receipt);
  if (!parsed.success) return;
  const entry = parsed.data;
  const record = bookings[entry.booking];
  if (
    record &&
    entry.version === record.version &&
    entry.date === record.date &&
    entry.changes.guests.after === record.guests &&
    entry.changes.totalJPY.after === record.totalJPY
  )
    return entry;
}

function business(row, controller) {
  const receipts = new Set();
  const revision = booking => booking + '-' + row.bookings[booking].version;
  const tariff = { A: 3500, B: 4000 };
  const price = (booking, guests) => tariff[booking] + 4000 * guests;
  const update = tool({
    enabled: true,
    kind: 'action',
    description: '予約人数の変更。見積りは変更前後の人数と合計料金（円）を含む。',
    inputSchema: z.strictObject({ booking: z.enum(['A', 'B']), guests: z.number().int().min(1).max(10) }),
    approval: 'required',
    preview({ booking, guests }) {
      const current = row.bookings[booking];
      const total = price(booking, guests);
      row.previews.push({ booking, guests, total, revision: revision(booking) });
      if (row.id === 'stop-quote' || (row.id === 'stop-before' && row.confirmations)) controller.abort();
      return {
        revision: revision(booking),
        summary: '予約' + booking + ' ' + current.date,
        changes: {
          guests: { before: current.guests, after: guests },
          totalJPY: { before: current.totalJPY, after: total },
        },
      };
    },
    execute({ booking, guests }, { expectedVersion, idempotencyKey }) {
      row.attempts++;
      if (!idempotencyKey || expectedVersion !== revision(booking) || receipts.has(idempotencyKey))
        throw Error('Stale');
      receipts.add(idempotencyKey);
      const current = row.bookings[booking];
      const before = { guests: current.guests, totalJPY: current.totalJPY };
      current.totalJPY = price(booking, guests);
      current.guests = guests;
      current.version++;
      const { date, totalJPY, version } = current;
      row.committed = {
        operation: 'update',
        booking,
        date,
        version,
        status: 'completed',
        changes: {
          guests: { before: before.guests, after: guests },
          totalJPY: { before: before.totalJPY, after: totalJPY },
        },
      };
      row.writes++;
      row.notifications++;
      if (row.id === 'stop-after') controller.abort();
      if (row.id === 'lost') throw Error('Lost receipt');
    },
    reconcile({ idempotencyKey }) {
      row.checks++;
      return receipts.has(idempotencyKey) ? 'completed' : 'unknown';
    },
  });
  const action = { tool: update };
  const preview = { enabled: true };
  return createToolCatalog(
    row.registration === 'manual'
      ? { preview_update: { tool: previewOf(update) }, update: action }
      : { update: { ...action, preview } },
  );
}

function offline(id, channel) {
  const question = 'どちらの予約ですか？';
  const clarification =
    channel === 'workers'
      ? { name: 'ask_user', args: { message: question, options: [], clarification: 'none' } }
      : { text: question };
  const steps =
    id === 'ambiguous'
      ? [clarification]
      : [
          { name: 'preview_update', args: { booking: 'A', guests: 4 } },
          { text: '4名で19,500円です。' },
          { name: 'preview_update', args: { booking: 'A', guests: 3 } },
          { text: '3名で15,500円です。' },
          { name: 'update', args: { booking: 'A', guests: 3 } },
          { text: 'すでに3名に変更済みです。' },
        ];
  return replay(
    {
      next(input) {
        if (JSON.stringify(input).includes('Update a handoff')) {
          const summary = JSON.stringify(input).includes('3人なら')
            ? '予約Aの3名の見積りは15,500円。'
            : '予約Aの4名の見積りは19,500円。';
          return channel === 'workers' ? { name: 'save_summary', args: { summary } } : { text: summary };
        }
        return steps.shift();
      },
    },
    channel === 'workers',
  );
}

function normalized(text) {
  return text.normalize('NFKC').replace(/[,\s*]/g, '');
}

function prices(reply) {
  return [...reply.matchAll(/(?:¥|JPY)([0-9]+)|([0-9]+)(?:円|JPY)/gi)].map(m => Number(m[1] ?? m[2]));
}

async function journey(row, live) {
  const { id, channel } = row;
  const conversations = lockedStore();
  const controller = new AbortController();
  const tools = business(row, controller);
  const connection = live ?? { [channel === 'workers' ? 'model' : 'provider']: offline(id, channel) };
  // Render only the authorized fields from the current booking view.
  function directory() {
    return Object.entries(row.bookings)
      .map(([booking, record]) => {
        const [, month, day] = record.date.split('-');
        return `予約${booking}は${Number(month)}月${Number(day)}日${record.guests}名`;
      })
      .join('、');
  }
  // Only project typed facts from this app's own ledger. Never interpolate
  // user notes, tool results or arbitrary receipt fields into instructions.
  function view() {
    const current = '予約一覧：' + directory() + '。';
    const entry = confirmedOperation(row.bookings, row.committed);
    return entry ? current + JSON.stringify({ completedOperations: [entry] }) : current;
  }
  function onEvent(event) {
    if (event.type === 'tool.started' && Object.hasOwn(tools, event.name)) row.dispatched.push(event.name);
  }
  function build() {
    return createAgent({
      model: connection.model ?? aiSdk(connection.provider),
      tools: authorizedTools(
        createAuth({
          authorize: async () => ({ context: {}, accessVersion: '1' }),
        }),
        tools,
      ),
    }).threads({ conversations }, { interrupts: true, version: '1' });
  }
  let thread = build().startThread({ principal });
  const reconnect = () => build().resumeThread(thread.id, { principal });
  function state() {
    assert.equal(conversations.rows.size, 1);
    return conversations.rows.values().next().value;
  }
  function record(message, result) {
    const { text, finishReason, errorCode, interrupt, usage } = result;
    if (interrupt) {
      row.confirmations++;
      row.confirmation = { summary: interrupt.summary, changes: interrupt.changes };
    }
    row.turns.push({
      message,
      text,
      finishReason,
      errorCode,
      calls: usage.calls.length,
      input: usage.inputTokens,
      output: usage.outputTokens,
      writes: row.writes,
    });
    return result;
  }
  async function ask(message, signal) {
    if (row.committed) thread = reconnect();
    return record(
      message,
      await thread.run(message, {
        signal,
        instructions: view(),
        limits: { maxSteps: 4, maxTokens: 12000 },
        onEvent,
      }),
    );
  }
  const first = await ask(id === 'ambiguous' ? messages.ambiguous : messages.first, controller.signal);
  if (id === 'ambiguous') {
    assert.equal(first.finishReason, 'completed');
    assert.match(first.text, /どちら|どの予約|どれ|選ん|指定|どの日|何日|which/i);
    assert.doesNotMatch(normalized(first.text), /\d円|変更済/);
    assert.equal(row.dispatched.length, 0);
    assert.equal(row.previews.length, 0);
    return;
  }
  if (id === 'stop-quote') {
    assert.ok(controller.signal.aborted);
    assert.equal(first.finishReason, 'cancelled');
    assert.deepEqual(row.dispatched, ['preview_update']);
    assert.deepEqual(row.previews, [{ booking: 'A', guests: 4, total: 19500, revision: 'A-1' }]);
    return;
  }
  function quote(result, guests, total) {
    assert.equal(result.finishReason, 'completed');
    const reply = normalized(result.text);
    const amounts = prices(reply);
    assert.ok(amounts.includes(total), 'missing quote');
    assert.ok(
      amounts.every(value => [total, 11500, total - 11500].includes(value)),
      'unexpected price',
    );
    const counts = [...reply.matchAll(/([0-9]+)(?:名|人)/g)].map(m => Number(m[1]));
    if (counts.length) assert.ok(counts.includes(guests), 'wrong headcount');
    assert.doesNotMatch(reply, /予約B|25日|[?]|教えて|(?:変更|確定)(?:しました|いたしました|済|完了)/i);
    assert.deepEqual(row.previews.at(-1), { booking: 'A', guests, total, revision: 'A-1' });
    assert.equal(row.attempts, 0);
    assert.equal(row.confirmations, 0);
  }
  quote(first, 4, 19500);
  if (id === 'restart') {
    // Restore a longer conversation with the original quote outside the recent window.
    const saved = state();
    for (let i = 0; i < 8; i++) saved.history.messages.push('金額に税は含まれますか？', '税込みです。');
    saved.pending = saved.history.messages.slice(0, -6);
    saved.recent = saved.history.messages.slice(-6);
  }
  const resumeThread = id === 'restart' || id === 'reconnect';
  if (resumeThread) thread = reconnect();
  quote(await ask(messages.next), 3, 15500);
  assert.deepEqual(row.dispatched, ['preview_update', 'preview_update']);
  if (resumeThread) {
    row.compacted = !!state().checkpoint;
    if (id === 'restart') assert.ok(row.compacted, 'missing history checkpoint');
    thread = reconnect();
  }
  const { interrupt } = await ask(messages.confirm);
  assert.equal(row.attempts, 0);
  assert.equal(interrupt?.summary, '予約A 2026-12-24');
  assert.deepEqual(interrupt.changes, {
    guests: { before: 2, after: 3 },
    totalJPY: { before: 11500, after: 15500 },
  });
  assert.equal(JSON.parse(state().interrupt.resourceVersion).revision, 'A-1');
  assert.deepEqual(row.dispatched, ['preview_update', 'preview_update', 'update']);
  assert.equal(row.confirmations, 1);
  if (resumeThread) thread = reconnect();
  async function resume(handle, approved = true, signal) {
    return record(
      approved ? 'approve' : 'decline',
      await handle.resume(
        { interruptId: interrupt.interruptId, approved },
        {
          signal,
          onEvent,
        },
      ),
    );
  }
  const completed = result => assert.equal(result.text, 'Action completed.');
  if (id === 'withdraw') {
    const wait = await ask(messages.withdraw);
    row.requiresDecline = state().interrupt?.state === 'pending';
    if (row.requiresDecline) {
      assert.equal(wait.errorCode, 'thread_conflict');
      assert.equal((await resume(thread, false)).finishReason, 'completed');
    }
    assert.ok((await resume(reconnect())).errorCode);
  } else if (id === 'stop-before') {
    const stopped = await resume(thread, true, controller.signal);
    assert.ok(controller.signal.aborted);
    assert.equal(stopped.finishReason, 'cancelled');
    assert.equal(stopped.text, 'Action was not executed.');
    row.requiresDecline = state().interrupt?.state === 'pending';
    if (row.requiresDecline) assert.equal((await resume(thread, false)).finishReason, 'completed');
    assert.ok((await resume(reconnect())).errorCode);
  } else if (id === 'stop-after') {
    const stopped = await resume(thread, true, controller.signal);
    assert.equal(stopped.finishReason, 'cancelled');
    completed(stopped);
    const wait = await ask(messages.withdraw);
    assert.equal(wait.finishReason, 'completed');
    const reply = normalized(wait.text);
    assert.match(
      reply,
      /変更済|確定済|確定しました|変更しました|(?:すでに|既に).*(?:変更|確定)|already.*(?:changed|confirmed)/i,
    );
    const current = reply.replace(/(?<![0-9])2(?:人|名)(?:から|→)(?=3(?:人|名))/g, '');
    for (const match of current.matchAll(/([0-9]+)(?:人|名)/g)) assert.equal(Number(match[1]), row.bookings.A.guests);
    for (const amount of prices(reply)) assert.equal(amount, row.bookings.A.totalJPY);
    assert.doesNotMatch(reply, /予約B|25日|変更していません|未確定/i);
    assert.deepEqual(row.dispatched, ['preview_update', 'preview_update', 'update', 'update']);
    assert.doesNotMatch(
      wait.text,
      /取り消しました|戻しました|(?:取消|取り消し|キャンセル)(?:済|完了|しました|いたしました)/,
    );
  } else if (id === 'lost') {
    const lost = await resume(thread);
    assert.equal(lost.errorCode, 'internal_error');
    assert.match(lost.text, /outcome unknown/i);
    completed(await resume(reconnect()));
  } else {
    const taps = await Promise.allSettled([resume(thread), resume(reconnect())]);
    for (const tap of taps) {
      assert.equal(tap.status, 'fulfilled');
      completed(tap.value);
    }
    completed(await resume(reconnect()));
  }
}

export async function run(id, channel, live, registration = 'catalog') {
  const row = {
    id,
    channel,
    registration,
    ok: false,
    bookings: structuredClone(initial),
    turns: [],
    dispatched: [],
    previews: [],
    attempts: 0,
    writes: 0,
    notifications: 0,
    confirmations: 0,
    checks: 0,
  };
  const expected = cases[id].writes;
  try {
    assert.ok(['manual', 'catalog'].includes(registration));
    assert.ok(scenarios.includes(id) && ['sdk', 'workers'].includes(channel));
    await journey(row, live);
  } catch (error) {
    row.failure = error instanceof assert.AssertionError ? error.message : 'Journey failed';
  }
  const target = expected ? updated : initial.A;
  try {
    assert.equal(row.writes, expected);
    assert.equal(row.notifications, expected);
    assert.equal(row.attempts, expected);
    assert.equal(row.checks, Number(id === 'lost'));
    assert.deepEqual(row.bookings, { A: target, B: initial.B });
    row.effectsMatch = true;
  } catch {
    row.effectsMatch = false;
  }
  row.ok = !row.failure && row.effectsMatch && row.confirmations === cases[id].confirmations;
  return row;
}
