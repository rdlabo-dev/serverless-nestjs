import { expect, it } from 'vitest';
import { prepareDialogue } from '../conversation/store.js';
import { prepareConversation, restore, snapshot, subjectKeys } from './conversation.js';

it('round-trips pending originals and a verbatim tail across a checkpoint without a model', () => {
  const messages = Array.from({ length: 6 }, (_, i) => String(i) + '🍷'.repeat(600));
  const checkpoint = { through: '1', summary: 'reviewed' };
  const saved = snapshot({ messages }, 2, checkpoint);
  expect(saved.history.messages.every((text) => Array.from(text).length === 512)).toBe(true);
  expect(saved.pending).toEqual(messages.slice(2, 4));
  expect(saved.recent).toEqual(messages.slice(4));
  const state = JSON.parse(JSON.stringify(saved));
  expect(restore(state)?.messages).toEqual([...saved.history.messages.slice(0, 2), ...messages.slice(2)]);
  const { projectHistory } = prepareConversation(state, 2, 16384);
  const prefix = JSON.stringify(projectHistory([4, 5, 6], 4, checkpoint).prefix);
  expect(prefix).toContain(messages[2]);
  expect(prefix).not.toContain(messages[4]);
  expect(prefix).toContain('reviewed');
});

it('recalls competing stock observations after a store reorders nested keys', () => {
  const lookup = (args: unknown, result: string) => ({ name: 'stock', args, result });
  const first = lookup({ filter: { sku: 'red', bins: [1, 2] } }, 'original');
  const changed = lookup({ filter: { bins: [1, 2], sku: 'red' } }, 'updated');
  const other = lookup({ filter: { bins: [2, 1], sku: 'red' } }, 'different');
  const saved = snapshot({
    messages: ['initial', 'ok', 'elsewhere', 'ok', 'recount', 'ok', 'latest', 'ok'],
    observations: [first, other, changed, lookup({}, 'x'.repeat(4100))].map((call, i) => ({
      turn: 2 * i + 1, tools: [call],
    })),
  }, 6);
  const { dialogue } = prepareDialogue(saved, 'recount', 6);
  const { pastObservations } = JSON.parse(dialogue[0]!.content);
  expect(pastObservations.map((row: { historicalEvidence: { turn: number } }) => row.historicalEvidence.turn)).toEqual([1, 5, 7]);
  const keys = (call: typeof first) => subjectKeys({ text: '', context: { tools: [call] } });
  expect(keys(first)).toEqual(keys(changed));
  expect(keys(first)).not.toEqual(keys(other));
});

it('keeps prior quantities as dated evidence when a new summary covers the original exchange', () => {
  const saved = snapshot({
    messages: ['old instruction', 'eleven', 'latest', 'now nine'],
    observations: [{ turn: 1, tools: [{ name: 'stock', args: {}, result: 11 }], references: ['private'] }],
  }, 2);
  const { projectHistory } = prepareConversation(saved, 2, 16384);
  const { prefix, offset } = projectHistory([0, 1, 2, 3, 4], 0, { through: '1', summary: 'Stock checked' });
  expect(offset).toBe(2);
  expect(JSON.stringify(prefix)).not.toMatch(/old instruction|eleven|private/);
  expect(JSON.parse(prefix.at(-1)!.content).pastObservations).toEqual([
    { historicalEvidence: { turn: 1, tools: [{ name: 'stock', args: {}, result: 11 }] } },
  ]);
});
