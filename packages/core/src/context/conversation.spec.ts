import { expect, it } from 'vitest';
import { prepareConversation, restore, snapshot } from './conversation.js';

it('round-trips pending originals and a verbatim tail across a checkpoint without a model', () => {
  const messages = Array.from({ length: 6 }, (_, i) => String(i) + '🍷'.repeat(600));
  const checkpoint = { through: '1', summary: 'reviewed' };
  const saved = snapshot({ messages }, 2, checkpoint);
  expect(saved.history.messages.every((text) => Array.from(text).length === 512)).toBe(true);
  expect(saved.pending).toEqual(messages.slice(2, 4));
  expect(saved.recent).toEqual(messages.slice(4));
  const state = JSON.parse(JSON.stringify(saved));
  expect(restore(state)?.messages).toEqual([...saved.history.messages.slice(0, 2), ...messages.slice(2)]);
  const { historyPrefix } = prepareConversation(state, 2, 16384);
  const prefix = JSON.stringify(historyPrefix(new Set([5, 6]), checkpoint));
  expect(prefix).toContain(messages[2]);
  expect(prefix).not.toContain(messages[4]);
  expect(prefix).toContain('reviewed');
});
