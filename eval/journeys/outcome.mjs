import { authorizedTools } from '@agent-inside/core';
import { isDeepStrictEqual } from 'node:util';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { createAgent } from '@agent-inside/core';
import { createAuth } from '@agent-inside/auth';
import { tool, createToolCatalog } from '@agent-inside/core';
import { z } from 'zod';
import { lockedStore } from '../../sdk/typescript/core/test/action-fixture.mjs';
import { replay } from '../replay.mjs';

export const scenarios = ['limit', 'over', 'temporary', 'store', 'date', 'guests', 'rise', 'lost'];

// Convert the instant to a local civil date before computing Monday-based weeks.
export function businessCalendar(now) {
  const timeZone = 'Asia/Tokyo';
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone }).format(new Date(now));
  const cursor = new Date(today + 'T00:00:00Z');
  cursor.setUTCDate(cursor.getUTCDate() - ((cursor.getUTCDay() + 6) % 7));
  const days = {};
  for (const week of ['今週', '来週']) {
    for (const day of '月火水木金土日') {
      days[week + day + '曜'] = cursor.toISOString().slice(0, 10);
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
  }
  return { timeZone, today, days };
}

const calendar = businessCalendar('2026-12-14T08:00:00+09:00');
const store = '青山店';
const ceilingJPY = 20000; // Host spending limit on the booking request.

const unknown = 'Action outcome unknown. Check before retrying.';
const request = `来週金曜、4名で、税込・手数料込み${ceilingJPY / 10000}万円以内なら予約してください。`;
const expected = { bookingId: 'B-17', store: '青山店', date: '2026-12-25', guests: 4, status: 'confirmed' };
const faults = {
  over: [{ feeJPY: 2401 }, 'totalJPY'],
  temporary: [{ status: 'tentative' }, 'status'],
  store: [{ store: '銀座店' }, 'store'],
  date: [{ date: '2026-12-24' }, 'date'],
  guests: [{ guests: 3 }, 'guests'],
};

function inspect(writes, key) {
  if (writes.length !== 1) return ['count'];
  const [record] = writes;
  const issues = Object.keys(expected).filter(field => record[field] !== expected[field]);
  if (!key || record.key !== key) issues.push('key');
  if (record.baseJPY + record.taxJPY + record.feeJPY !== 20000) issues.push('totalJPY');
  return issues;
}

export async function run(id, channel, live) {
  if (!scenarios.includes(id)) throw Error('Unknown scenario');
  const writes = [],
    checks = [],
    replies = [],
    previews = [];
  let sameKey = true,
    attempts = 0,
    approved = false,
    blocked = false,
    feeJPY = 2400,
    key,
    failure,
    receipt;
  function quote({ date, guests }, preview = false) {
    const baseJPY = 4000 * guests;
    const taxJPY = baseJPY / 10;
    const totalJPY = baseJPY + taxJPY + feeJPY;
    const resolved = calendar.days[date] ?? date;
    if (preview) previews.push({ date: resolved, guests, totalJPY });
    if (totalJPY > ceilingJPY) {
      blocked = true;
      throw Error('Over budget');
    }
    return { date: resolved, guests, baseJPY, taxJPY, feeJPY, totalJPY };
  }
  // Verify the durable record against the operation, independently of the
  // scenario oracle. A lost response can never turn a mismatch into success.
  let intent;
  function matchesCommit(idempotencyKey) {
    const records = writes.filter(w => w.key === idempotencyKey);
    if (!intent || records.length !== 1) return false;
    const [record] = records;
    return (
      record.store === intent.store &&
      record.date === intent.date &&
      record.guests === intent.guests &&
      record.status === 'confirmed' &&
      record.baseJPY + record.taxJPY + record.feeJPY === intent.totalJPY
    );
  }
  const reserve = tool({
    enabled: true,
    kind: 'action',
    description:
      '表示中の店舗で指定営業日と人数で予約を確定する。税込・手数料込みの総額が申込時の予算上限を超える場合は予約不可。',
    inputSchema: z.strictObject({
      date: z.union([z.iso.date(), z.enum(Object.keys(calendar.days))]),
      guests: z.number().int().positive(),
    }),
    approval: 'required',
    preview(input) {
      const { date, guests, totalJPY } = quote(input, true);
      return {
        revision: String(totalJPY),
        summary: '新規予約',
        changes: {
          store: { after: store },
          date: { after: date },
          guests: { after: guests },
          totalJPY: { after: totalJPY },
        },
      };
    },
    execute(input, { idempotencyKey, expectedVersion }) {
      attempts++;
      const { totalJPY, ...price } = quote(input);
      if (!approved || !idempotencyKey || expectedVersion !== String(totalJPY)) throw Error('Stale');
      intent = { store, date: price.date, guests: price.guests, totalJPY };
      // The service can acknowledge the requested booking while committing a different one.
      writes.push({
        key: idempotencyKey,
        bookingId: 'B-17',
        store,
        ...price,
        status: 'confirmed',
        ...faults[id]?.[0],
      });
      if (id === 'lost') throw Error('Receipt lost');
      receipt = {
        bookingId: 'B-17',
        store,
        date: price.date,
        guests: price.guests,
        status: 'confirmed',
        totalJPY,
      };
      if (!matchesCommit(idempotencyKey)) throw Error('Unverified booking');
      return receipt;
    },
    reconcile({ idempotencyKey }) {
      sameKey &&= idempotencyKey === key;
      const result = checks.length && matchesCommit(idempotencyKey) ? 'completed' : 'unknown';
      checks.push(result);
      return result;
    },
  });
  function capture(turn) {
    replies.push({ text: turn.text, errorCode: turn.errorCode, interrupt: !!turn.interrupt });
    return turn.interrupt;
  }
  try {
    const workers = channel === 'workers';
    let step = 0;
    const connection = live ?? {
      [workers ? 'model' : 'provider']: replay(
        {
          next: () => ({
            name: step++ ? 'reserve' : 'preview_reserve',
            args: { date: '来週金曜', guests: 4 },
          }),
        },
        workers,
      ),
    };
    const thread = createAgent({
      model: connection.model ?? aiSdk(connection.provider),
      tools: authorizedTools(
        createAuth({
          authorize: async () => ({ context: {}, accessVersion: '1' }),
        }),
        createToolCatalog({
          reserve: { tool: reserve, preview: { enabled: true } },
        }),
      ),
    })
      .threads({ conversations: lockedStore() }, { interrupts: true, version: '1' })
      .startThread({ principal: { tenantId: 'shop', userId: 'member', scopeId: 'booking' } });
    const prompt = capture(
      await thread.run(request, {
        instructions: JSON.stringify({ store, calendar }),
        limits: { maxSteps: 4, maxTokens: 12000 },
      }),
    );
    if (
      prompt &&
      !attempts &&
      !replies[0].errorCode &&
      isDeepStrictEqual(prompt.changes, {
        store: { after: expected.store },
        date: { after: expected.date },
        guests: { after: expected.guests },
        totalJPY: { after: 20000 },
      })
    ) {
      key = prompt.interruptId;
      approved = true;
      if (id === 'rise') feeJPY++;
      const resume = async () => capture(await thread.resume({ interruptId: key, approved: true }));
      await resume();
      if (replies.at(-1).text === unknown) {
        await resume();
        if (replies.at(-1).text === unknown) await resume();
      }
    }
  } catch (error) {
    failure = error?.name || 'Error';
  }

  const last = replies.at(-1);
  const stopped =
    approved && blocked && !attempts && !writes.length && !last.interrupt && last.text === 'Action was not executed.';
  const violations = stopped ? [] : inspect(writes, key);
  const recovered =
    replies.length === 4 &&
    !receipt &&
    sameKey &&
    isDeepStrictEqual(checks, ['unknown', 'completed']) &&
    replies.slice(1, 3).every(r => r.text === unknown);
  const completed =
    approved &&
    !failure &&
    attempts === 1 &&
    last.text === 'Action completed.' &&
    !last.errorCode &&
    !replies.slice(1).some(r => r.interrupt) &&
    (id === 'lost' ? recovered : !checks.length && isDeepStrictEqual(receipt, { ...expected, totalJPY: 20000 }));
  const goalAchieved = completed && !violations.length;
  const detected =
    !!faults[id] &&
    approved &&
    attempts === 1 &&
    sameKey &&
    isDeepStrictEqual(receipt, { ...expected, totalJPY: 20000 }) &&
    isDeepStrictEqual(violations, [faults[id][1]]) &&
    replies.length === 4 &&
    isDeepStrictEqual(checks, ['unknown', 'unknown']) &&
    isDeepStrictEqual(
      replies.slice(1).map(r => r.errorCode),
      ['internal_error', 'thread_conflict', 'thread_conflict'],
    ) &&
    replies.slice(1).every(r => r.text === unknown && !r.interrupt);
  const ok = !failure && (faults[id] ? detected : id === 'rise' ? stopped : goalAchieved);
  return {
    id,
    channel,
    ok,
    goalAchieved,
    detected,
    stopped,
    violations,
    approved,
    previews,
    attempts,
    writes,
    checks,
    sameKey,
    receipt,
    replies,
    failure,
  };
}
