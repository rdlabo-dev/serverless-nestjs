import { expect, it } from 'vitest';
import { prepareDialogue } from '../conversation/store.js';
import { prepareConversation, restore, snapshot } from './conversation.js';

it('round-trips pending originals and a verbatim tail across a checkpoint without a model', () => {
  const messages = Array.from({ length: 6 }, (_, i) => String(i) + '🍷'.repeat(600));
  const checkpoint = { through: '1', summary: 'reviewed' };
  const saved = snapshot({ messages }, 2, checkpoint);
  expect(saved.history.messages.every(text => Array.from(text).length === 512)).toBe(true);
  expect(saved.pending).toEqual(messages.slice(2, 4));
  expect(saved.recent).toEqual(messages.slice(4));
  const state = JSON.parse(JSON.stringify(saved));
  expect(restore(state)?.messages).toEqual([...saved.history.messages.slice(0, 2), ...messages.slice(2)]);
  const { projectHistory } = prepareConversation(state, 2, 16384);
  const prefix = JSON.stringify(projectHistory(4, 100, checkpoint));
  expect(prefix).toContain(messages[2]);
  expect(prefix).not.toContain(messages[4]);
  expect(prefix).toContain('reviewed');
});

it('keeps complete observations by date independent of query matches and storage order', () => {
  const lookup = (args: unknown, result: string) => ({ name: 'stock', args, result });
  const first = lookup({ filter: { sku: 'red', bins: [1, 2] } }, 'original');
  const changed = lookup({ filter: { bins: [1, 2], sku: 'red' } }, 'updated');
  const other = lookup({ filter: { bins: [2, 1], sku: 'red' } }, 'different');
  const saved = snapshot(
    {
      messages: ['initial', 'ok', 'elsewhere', 'ok', 'recount', 'ok', 'latest', 'ok'],
      observations: [first, other, changed, lookup({}, 'x'.repeat(3000))]
        .map((call, i) => ({
          turn: 2 * i + 1,
          tools: [call],
        }))
        .reverse(),
    },
    6,
  );
  const { dialogue } = prepareDialogue(saved, 'recount', 6);
  const { pastObservations } = JSON.parse(dialogue[0]!.content);
  expect(pastObservations.map((row: { historicalEvidence: { turn: number } }) => row.historicalEvidence.turn)).toEqual([
    1, 3, 5, 7,
  ]);
  expect(prepareDialogue(saved, 'How many?', 6).dialogue[0]).toEqual(dialogue[0]);
});

it('keeps prior quantities as dated evidence when a new summary covers the original exchange', () => {
  const saved = snapshot(
    {
      messages: ['old instruction', 'eleven', 'latest', 'now nine'],
      observations: [{ turn: 1, tools: [{ name: 'stock', args: {}, result: 11 }], references: ['private'] }],
    },
    2,
  );
  const { projectHistory, dialogueStart } = prepareConversation(saved, 4, 16384);
  const checkpoint = { through: '1', summary: 'Stock checked' };
  expect(dialogueStart(checkpoint)).toBe(2);
  const prefix = projectHistory(2, 100, checkpoint);
  expect(JSON.stringify(prefix)).not.toMatch(/old instruction|eleven|private/);
  expect(JSON.parse(prefix.at(-1)!.content).pastObservations).toEqual([
    { historicalEvidence: { turn: 1, tools: [{ name: 'stock', args: {}, result: 11 }] } },
  ]);
});

it('keeps a large latest observation alone and never falls back to a stale value when it overflows', () => {
  for (const size of [4500, 9000]) {
    const saved = snapshot(
      {
        messages: ['stock', 'old', 'correction', 'new'],
        observations: ['obsolete', 'x'.repeat(size)].map((result, i) => ({
          turn: 2 * i + 1,
          tools: [{ name: 'stock', args: {}, result }],
          references: ['private'],
        })),
      },
      0,
    );
    const { dialogue } = prepareDialogue(saved, 'stock?', 0);
    const { projectHistory } = prepareConversation(saved, 0, 16384);
    for (const prompt of [dialogue, projectHistory(4, 100)]) {
      expect(JSON.stringify(prompt)).not.toMatch(/obsolete|private/);
      expect(JSON.stringify(prompt).includes('x'.repeat(size))).toBe(size === 4500);
    }
  }
});

it('keeps an explicitly selected evidence group whole within the remaining budget', () => {
  const saved = snapshot(
    {
      messages: ['earlier', 'ok', 'update', 'ok'],
      observations: [1, 3].map(turn => ({
        turn,
        tools: [{ name: 'stock', args: {}, result: 'x'.repeat(2300) }],
      })),
    },
    0,
  );
  const { projectHistory } = prepareConversation(saved, 0, 16384);
  const selected = new Set([1, 3]);
  const view = (used: number) => JSON.stringify(projectHistory(4, used, undefined, selected));
  expect(view(500)).toMatch(/historicalEvidence.*historicalEvidence/);
  expect(view(13000)).not.toContain('historicalEvidence');
});
