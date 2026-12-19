import { expect, it } from 'vitest';
import { packWithMemory } from './request.js';

function size(value: unknown) {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

it('trims only the selected tail at the exact serialized UTF-8 boundary without mutating input', () => {
  const body = { messages: ['User'], options: ['🍷', 'a"b'] };
  const one = { ...body, options: ['🍷'] };
  expect(packWithMemory(body, { maxBytes: size(one), trimTail: 'options' })).toEqual(one);
  expect(packWithMemory(body, { maxBytes: size(one) - 1, trimTail: 'options' })).toEqual({
    ...body,
    options: [],
  });
  expect(body.options).toHaveLength(2);
  expect(() => packWithMemory(body, { maxBytes: 1, trimTail: 'options' })).toThrow(RangeError);
});
it('protects the checkpoint, drops duplicate evidence and reports missing history', () => {
  const checkpoint = { through: 'a', summary: 'Handoff' };
  const memory = {
    checkpoint,
    batch: { through: 'b', ids: ['b'], turns: ['€'.repeat(500)] },
    pending: [
      { id: 'c', text: 'c' },
      { id: 'd', text: 'd' },
    ],
  };
  const result = packWithMemory(
    { messages: ['c'], options: ['x'.repeat(500)] },
    { memory, maxBytes: 200, trimTail: 'options', visible: new Set(['c']) },
  );
  expect(result).toEqual({
    messages: ['c'],
    options: [],
    memory: { checkpoint, incomplete: true, pending: [{ id: 'd', text: 'd' }] },
  });
  expect(size(result)).toBeLessThanOrEqual(200);
});

it('keeps host controls when the final memory field has no wire cost', () => {
  const body = { messages: ['x'], controls: ['first', 'second'] };
  const options = { maxBytes: size(body), trimTail: 'controls' as const, visible: new Set(['shown']) };
  for (const memory of [{}, { pending: [] }, { pending: [{ id: 'shown', text: 'x' }] }]) {
    expect(packWithMemory(body, { ...options, memory })).toEqual(body);
  }
  const memory = { checkpoint: { through: 'a', summary: 'covered' } };
  const complete = { ...body, memory };
  expect(packWithMemory(body, { ...options, memory, maxBytes: size(complete) })).toEqual(complete);
});
