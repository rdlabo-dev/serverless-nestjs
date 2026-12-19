import { expect, expectTypeOf, test } from 'vitest';
import { previewMatches } from '../agent/preview.js';
import { validateDisplay, validatePreview, type ActionPolicy, type ToolPreview } from './preview.js';

const preview = {
  revision: 'r1',
  summary: 'Book',
  changes: { fee: { before: null }, guests: { after: [1, 2] } },
  warnings: ['a', 'b'],
};

test('only constant not_required can omit a preview', () => {
  type Policy = ActionPolicy<{ quantity: number }, { limit: number }>;
  expectTypeOf({ approval: 'not_required' } as const).toMatchTypeOf<Policy>();
  expectTypeOf({ approval: 'required' } as const).not.toMatchTypeOf<Policy>();
  expectTypeOf({ approval: () => 'not_required' as const }).not.toMatchTypeOf<Policy>();
  const policy: Policy = {
    approval: async ({ quantity }, { context }) => (quantity > context.limit ? 'required' : 'not_required'),
    preview: async ({ quantity }) => ({ ...preview, changes: { guests: { after: quantity } } }),
  };
  expectTypeOf(policy.preview).toBeFunction();
});

test('snapshot detaches all fields and ignores only object key order', async () => {
  const source = structuredClone(preview);
  const saved = validatePreview(source);
  source.changes.guests.after.reverse();
  source.warnings.push('c');
  expect(saved).toEqual(preview);
  const { guests, fee } = preview.changes;
  expect(await previewMatches(saved, { ...preview, changes: { guests, fee } })).toBe(true);
  for (const change of [
    { revision: 'r2' },
    { summary: 'Cancel' },
    { changes: source.changes },
    { warnings: ['b', 'a'] },
    { warnings: source.warnings },
  ])
    expect(await previewMatches(saved, { ...preview, ...change })).toBe(false);
});

test('invalid or lossy previews cannot be used for approval', () => {
  for (const change of [
    { revision: ' ' },
    { revision: '\uFEFF' },
    { summary: '\n' },
    { changes: [] },
    { changes: { fee: {} } },
    { changes: { fee: { before: 1, extra: 2 } } },
    { warnings: null },
    { warnings: [false] },
    { ignored: true },
    { changes: { fee: { before: undefined } } },
    { changes: { fee: { after: Infinity } } },
  ])
    expect(() => validatePreview({ ...preview, ...change })).toThrow(TypeError);
  let calls = 0;
  expect(() =>
    validatePreview({
      ...preview,
      get revision() {
        calls++;
        return 'r2';
      },
    }),
  ).toThrow(TypeError);
  expect(calls).toBe(0);
});

test('the compact UTF-8 preview limit includes all fields', () => {
  const base: ToolPreview = { ...preview, summary: '€' };
  const padding = 16 * 1024 - new TextEncoder().encode(JSON.stringify(base)).length;
  const full = { ...base, summary: base.summary + 'x'.repeat(padding) };
  expect(validatePreview(full)).toEqual(full);
  expect(() => validatePreview({ ...full, summary: full.summary + 'x' })).toThrow(/preview/i);
});

test('public preview data cannot carry a revision', () => {
  const { revision: _, ...display } = preview;
  expect(validateDisplay(display)).toEqual(display);
  expect(() => validateDisplay(preview)).toThrow(TypeError);
});
