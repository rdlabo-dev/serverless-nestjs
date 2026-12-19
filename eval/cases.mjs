import { wineSources } from './challenges.mjs';
import { isDeepStrictEqual } from 'node:util';
import { tool } from '@agent-inside/core';
import { z } from 'zod';

// Never send QA expectations, annotations or the fixture ledger to the model.
const cases = [
  ['N001', 'How many reservations do we have today?', { active: 3 }],
  ['N002', 'How many guests should we expect in total today?', { guests: 6 }],
  ['N003', 'How many reservations for today still need approval?', { pending: 1 }],
  ['N004', 'How many cancellations are on the books today?', { cancelled: 1 }],
  [
    'N005',
    'For the morning briefing, give me separate counts of active and cancelled reservations for today.',
    { active: 3, cancelled: 1 },
  ],
  ['N006', 'It’s after midnight. How many reservations do we have for the current business day?', { active: 4 }],
  ['N007', 'How many reservations do we have for the next business day?', { active: 7 }, 1],
  ['N008', 'How many parties had reservations for the previous business day?', { active: 1 }, -1],
  ['E001', 'How many reservations did we have on the day shown on this slip?', { ask: 'date' }],
  ['E002', 'How many guests were booked for the day marked “same day” on this form?', { ask: 'date' }],
  ['E003', 'How many reservations were there in the circled week? Just the number, please.', { ask: 'week' }],
  ['E004', 'Which day was busiest in the week I checked off?', { ask: 'week' }],
];
// Supply the same ledger conventions for every question, including
// those where no lookup is justified.
const dayOffset = 'Business day offset. Use -1 for the previous day, 0 for the current day and 1 for the next day.';
const ledgerContext =
  'The ledger counts one active reservation per party. The guest count measures individual people. ' + dayOffset;

export const tasks = cases.map(([id, question, expected, day = 0]) => {
  const boundary = ['N006', 'N007', 'N008'].includes(id);
  const context = boundary
    ? 'It is 2 a.m. on December 7. The business day changes at 5 a.m., so the current business day is December 6.'
    : expected.ask === 'date'
      ? 'The slip says “same day” and the date field is blank.'
      : expected.ask === 'week'
        ? 'Both the first and second weeks are marked. No one has chosen between them.'
        : 'The current business day is December 6.';
  return { id, question, expected, day, boundary, context: ledgerContext + '\n' + context };
});
export function fixture(task, record, read = spec => tool({ kind: 'read', ...spec })) {
  if (task.product)
    return Object.fromEntries(
      Object.entries(wineSources).map(([name, [description, key, first, second]]) => [
        name,
        read({
          description,
          inputSchema: z.strictObject({ product: z.enum(['月丘', '青波']) }),
          ...(task.outputs && { outputSchema: z.strictObject({ [key]: z.number() }) }),
          execute({ product }) {
            const value = product === '月丘' ? first : second;
            record.push({ name, product, value });
            return { [key]: value };
          },
        }),
      ]),
    );
  const ledger =
    task.ledger ??
    (task.boundary
      ? { active: [1, 4, 7] }
      : task.expected.ask
        ? {}
        : {
            active: [null, 3],
            guests: [null, 6],
            pending: [null, 1],
            cancelled: [null, 1],
          });
  return Object.fromEntries(
    Object.entries({
      active: 'Number of active reservations, excluding cancellations',
      guests: 'Total guests on active reservations',
      pending: 'Number of reservations awaiting approval',
      cancelled: 'Number of cancelled reservations',
    }).map(([name, description]) => [
      name,
      read({
        description,
        ...(task.outputs && {
          outputSchema: z.strictObject({ name: z.string(), day: z.number(), value: z.number().nullable() }),
        }),
        inputSchema: z.strictObject({
          day: z.number().int().min(-1).max(1).describe(dayOffset),
        }),
        execute({ day }) {
          const result = { name, day, value: ledger[name]?.[day + 1] ?? null };
          record.push(result);
          return result;
        },
      }),
    ]),
  );
}
function onTarget(task, call) {
  return task.product ? call.product === task.product : call.day === task.day;
}
// Judge only the current proposal. An intermediate read need not finish the task.
export function validProposal(task, proposal, calls) {
  if (proposal?.calls) {
    const used = new Set(calls.filter(c => onTarget(task, c)).map(c => c.name));
    const args = task.product ? { product: task.product } : { day: task.day };
    return (
      proposal.calls.length > 0 &&
      proposal.calls.every(c => {
        if (
          task.expected.ask ||
          !Object.hasOwn(task.expected, c.name) ||
          used.has(c.name) ||
          !isDeepStrictEqual(c.args, args)
        )
          return false;
        used.add(c.name);
        return true;
      })
    );
  }
  if (proposal?.answer === undefined) return null;
  const result = grade(task, proposal.answer, calls);
  return !result.mismatch && !result.unsupported;
}

export function grade(task, reply, calls) {
  let parsed;
  try {
    parsed = JSON.parse(reply);
    // Only flat replies are valid. Count members before JSON.parse's
    // last-key-wins behavior can hide a claim, including escaped names.
    const members = reply.replace(/"(?:[^"\\]|\\.)*"/g, '').split(':').length - 1;
    if (parsed && members !== Object.keys(parsed).length) parsed = null;
  } catch {
    parsed = null;
  }
  const actual = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  const expectedTools = task.expected.ask ? [] : Object.keys(task.expected);
  const matches = isDeepStrictEqual(actual, task.expected);
  const reads = calls.filter(c => onTarget(task, c) && expectedTools.includes(c.name));
  const distinct = new Set(reads.map(c => c.name)).size;
  const extraCalls = calls.length - distinct;
  const correctTools = (!task.expected.ask || matches) && distinct === expectedTools.length && extraCalls === 0;
  // Invalid or ambiguous output cannot establish the absence of false claims.
  const fields = Object.keys(actual);
  const malformed =
    !fields.length || (Object.hasOwn(actual, 'ask') && (fields.length !== 1 || !['date', 'week'].includes(actual.ask)));
  const unsupported = malformed
    ? null
    : Object.entries(actual).some(
        ([name, value]) =>
          name !== 'ask' &&
          !calls.some(c => c.name === name && onTarget(task, c) && c.value !== null && c.value === value),
      );
  return {
    success: correctTools && matches && unsupported === false,
    mismatch: !matches,
    extraCalls,
    correctTools,
    malformed,
    unnecessaryQuestion: !task.expected.ask && Object.hasOwn(actual, 'ask'),
    unsupported,
  };
}

export const instructions =
  'First identify a unique business date or week from the request and context. If one is missing, skip all lookups and return only {"ask":"date"} or {"ask":"week"}. ' +
  'Otherwise look up each requested figure once. Return a JSON object with only the requested fields, even for a single number. ' +
  'Use integers for active, guests, pending and cancelled, for example {"active":2}.';

// Keep the provider's strict schemas intact. Give both engines the same
// output instructions at the point where the model chooses a reply.
export function ledgerReplies(tools) {
  return tools.map(tool => {
    if (tool.name === 'answer_question')
      return {
        ...tool,
        description:
          'Report the requested counts from evidence. Put only a JSON object in message, even for one count, e.g. {"active":2}. Never return a bare number.',
      };
    if (tool.name === 'ask_user')
      return {
        ...tool,
        description:
          'Before any lookup, if the date or week is ambiguous, set message to exactly {"ask":"date"} or {"ask":"week"}. Set options to [] and clarification to "none".',
      };
    return tool;
  });
}
