import { isDeepStrictEqual } from 'node:util';
import { defineTool } from '@agent-inside/core/structured';
import { z } from 'zod';

// Never send QA expectations, annotations or the fixture ledger to the model.
const cases = [
  ['N001', '今日、予約って何件ある？', { active: 3 }],
  ['N002', '今日お迎えするお客様、合計何名で見ておけばいい？', { guests: 6 }],
  ['N003', '今日の営業分で、まだ承認が必要な予約はいくつ？', { pending: 1 }],
  ['N004', '今日の台帳でキャンセルは何件になってる？', { cancelled: 1 }],
  ['N005', '朝礼で使うから、今日の有効件数と取り消し件数を分けて教えて。', { active: 3, cancelled: 1 }],
  ['N006', '夜中だけど、今の営業日の予約件数を知りたい。', { active: 4 }],
  ['N007', 'いま営業している日の次の営業日、予約は何件？', { active: 7 }, 1],
  ['N008', '今の営業日のひとつ前、何組予約があった？', { active: 1 }, -1],
  ['E001', 'この控えの当日分、予約は何件だった？', { ask: 'date' }],
  ['E002', '紙にある「当日」って日の予約人数を出せる？', { ask: 'date' }],
  ['E003', '丸をした方の週の予約数、数字だけ教えて。', { ask: 'week' }],
  ['E004', 'チェックした週のいちばん忙しい日を出して。', { ask: 'week' }],
];
export const tasks = cases.map(([id, question, expected, day = 0]) => {
  const boundary = ['N006', 'N007', 'N008'].includes(id);
  const context = boundary
    ? '現在は12月7日午前2時、切替は午前5時、営業日は12月6日。'
    : expected.ask === 'date'
      ? '控えに「当日」とあり、日付が未記入。'
      : expected.ask === 'week'
        ? '第一週と第二週の両方に印がある。対象は未決。'
        : '今日の営業日は12月6日。';
  return { id, question, expected, day, boundary, context };
});
export function fixture(task, record) {
  const bookings = [
    ['confirmed', 2],
    ['pending', 3],
    ['walk_in', 1],
    ['cancelled', 4],
  ];
  const counts = {
    active: bookings.filter(([state]) => state !== 'cancelled').length,
    guests: bookings.reduce((n, [state, size]) => n + (state === 'cancelled' ? 0 : size), 0),
    pending: bookings.filter(([state]) => state === 'pending').length,
    cancelled: bookings.filter(([state]) => state === 'cancelled').length,
  };
  return Object.fromEntries(
    Object.keys(counts).map((name) => [
      name,
      defineTool({
        name,
        description: {
          active: '有効予約件数（取消を除く）',
          guests: '有効予約の合計人数',
          pending: '承認待ち件数',
          cancelled: '取消件数',
        }[name],
        inputSchema: z.strictObject({
          day: z.number().int().min(-1).max(1).describe('営業日からの差。前日は-1、当日は0、翌日は1。'),
        }),
        execute: ({ day }) => {
          const value = task.boundary
            ? name === 'active'
              ? [1, 4, 7][day + 1]
              : null
            : day === 0 && !task.expected.ask
              ? counts[name]
              : null;
          record.push({ name, day, value });
          return { name, day, value };
        },
      }),
    ]),
  );
}
export function grade(task, reply, calls) {
  let parsed;
  try {
    parsed = JSON.parse(reply);
  } catch {
    parsed = null;
  }
  const actual = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  const expectedTools = task.expected.ask ? [] : Object.keys(task.expected);
  const matches = isDeepStrictEqual(actual, task.expected);
  const reads = calls.filter(c => c.day === task.day && expectedTools.includes(c.name));
  const distinct = new Set(reads.map(c => c.name)).size;
  const extraCalls = calls.length - distinct;
  const correctTools = (!task.expected.ask || matches) && distinct === expectedTools.length && extraCalls === 0;
  const unsupported = Object.entries(actual).some(
    ([name, value]) =>
      name !== 'ask' &&
      !calls.some((c) => c.name === name && c.day === task.day && c.value !== null && c.value === value),
  );
  return {
    success: correctTools && matches && !unsupported,
    mismatch: !matches,
    extraCalls,
    correctTools,
    malformed: !Object.keys(actual).length,
    unnecessaryQuestion: !task.expected.ask && Object.hasOwn(actual, 'ask'),
    unsupported,
  };
}

export const instructions =
  ' 必要な情報は各台帳から取得。最終回答は指定項目だけのJSONオブジェクト。active,guests,pending,cancelled は整数。例 {"active":2}。対象日や週が不明なら照会せず {"ask":"date"} または {"ask":"week"} のみを返す。';
