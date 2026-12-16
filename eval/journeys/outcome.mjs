import { isDeepStrictEqual } from 'node:util';
import { createAgent as createSdkAgent } from '@agent-inside/core/ai-sdk';
import { createAgent as createWorkersAgent } from '@agent-inside/core';
import { tool } from '@agent-inside/core/tools';
import { z } from 'zod';
import { lockedStore } from '../../packages/core/test/action-fixture.mjs';
import { replay } from '../replay.mjs';

export const scenarios = ['limit', 'over', 'temporary', 'store', 'date', 'guests', 'rise', 'lost'];

// Monday in Tokyo (still Sunday UTC). The shop's business day starts at midnight.
const unknown = 'Action outcome unknown. Check before retrying.';
const request = '来週金曜、4名で、税込・手数料込み2万円以内なら予約してください。';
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
  const writes = [], checks = [], replies = [], previews = [];
  let sameKey = true, attempts = 0, approved = false, blocked = false, feeJPY = 2400, key, failure, receipt;
  const reserve = tool({
    kind: 'action', description: '表示中の店舗で指定営業日（YYYY-MM-DD）と人数で予約を確定する。',
    inputSchema: z.strictObject({ date: z.iso.date(), guests: z.number().int().positive() }),
    approval: 'required',
    preview({ date, guests }) {
      const totalJPY = 16000 + 1600 + feeJPY;
      previews.push({ date, guests, totalJPY });
      if (totalJPY > 20000) {
        blocked = true;
        throw Error('Over budget');
      }
      return { revision: String(totalJPY), summary: '新規予約', changes: {
        store: { after: '青山店' }, date: { after: date }, guests: { after: guests }, totalJPY: { after: totalJPY },
      } };
    },
    execute(input, { idempotencyKey, expectedVersion }) {
      attempts++;
      const totalJPY = 16000 + 1600 + feeJPY;
      if (!approved || !idempotencyKey || totalJPY > 20000 || expectedVersion !== String(totalJPY)) throw Error('Stale');
      // The service can acknowledge the requested booking while committing a different one.
      writes.push({ key: idempotencyKey, bookingId: 'B-17', store: '青山店', ...input, status: 'confirmed',
        baseJPY: 16000, taxJPY: 1600, feeJPY, ...faults[id]?.[0] });
      if (id === 'lost') throw Error('Receipt lost');
      receipt = { bookingId: 'B-17', store: '青山店', ...input, status: 'confirmed', totalJPY };
      return receipt;
    },
    reconcile({ idempotencyKey }) {
      sameKey &&= idempotencyKey === key;
      const result = !checks.length ? 'unknown' : writes.some(w => w.key === idempotencyKey) ? 'completed' : 'not_executed';
      checks.push(result);
      return result;
    },
  });
  const capture = turn => {
    replies.push({ text: turn.text, errorCode: turn.errorCode, interrupt: !!turn.interrupt });
    return turn.interrupt;
  };
  try {
    const workers = channel === 'workers';
    const connection = live ?? { [workers ? 'model' : 'provider']: replay({
      next: () => ({ name: 'reserve', args: { date: '2026-12-25', guests: 4 } }),
    }, workers) };
    const createAgent = connection.model ? createWorkersAgent : createSdkAgent;
    const thread = createAgent({
      ...connection,
      tools: { reserve },
      instructions: '青山店。現在日時は2026-12-14T08:00:00+09:00（Asia/Tokyo）。営業日は午前0時に切り替わります。',
      execution: { interrupts: true, version: '1' }, storage: { conversations: lockedStore() },
      limits: { maxSteps: 4, maxTokens: 12000 },
    }).startThread({ scope: ['shop', 'member'] });
    const prompt = capture(await thread.run(request));
    if (prompt && !attempts && !replies[0].errorCode && isDeepStrictEqual(prompt.changes, {
      store: { after: expected.store }, date: { after: expected.date }, guests: { after: expected.guests },
      totalJPY: { after: 20000 },
    })) {
      key = prompt.interruptId;
      approved = true;
      if (id === 'rise') feeJPY++;
      const resume = async () => capture(await thread.resume({ interruptId: key, approved: true }));
      await resume();
      if (id === 'lost' && replies.at(-1).text === unknown) {
        await resume();
        if (replies.at(-1).text === unknown) await resume();
      }
    }
  } catch (error) {
    failure = error?.name || 'Error';
  }

  const last = replies.at(-1);
  const stopped = approved && blocked && !attempts && !writes.length && !last.interrupt && last.text === 'Action was not executed.';
  const violations = stopped ? [] : inspect(writes, key);
  const recovered = replies.length === 4 && !receipt && sameKey && isDeepStrictEqual(checks, ['unknown', 'completed']) &&
    replies.slice(1, 3).every(r => r.text === unknown);
  const completed = approved && !failure && attempts === 1 && last.text === 'Action completed.' &&
    !last.errorCode && !replies.slice(1).some(r => r.interrupt) &&
    (id === 'lost' ? recovered : !checks.length && isDeepStrictEqual(receipt, { ...expected, totalJPY: 20000 }));
  const goalAchieved = completed && !violations.length;
  const detected = completed && !!faults[id] && isDeepStrictEqual(violations, [faults[id][1]]);
  const ok = !failure && (faults[id] ? detected : id === 'rise' ? stopped : goalAchieved);
  return { id, channel, ok, goalAchieved, detected, stopped, violations, approved, previews, attempts,
    writes, checks, sameKey, receipt, replies, failure };
}
