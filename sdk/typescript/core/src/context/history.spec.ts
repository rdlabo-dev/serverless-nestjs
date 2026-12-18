import { describe, expect, it } from 'vitest';
import { packEntries, packTurns, unpackTurns } from './history.js';
import type { Entry } from './history.js';

const policy = {
  maxTextLength: 100,
  startsTurn: (text: string) => text.startsWith('user '),
  tailEntry: (text: string) => text.startsWith('event '),
};
function cost(s: string) {
  return new TextEncoder().encode(JSON.stringify(s)).length + 1;
}
// packTurns charges the serialized envelope base before pricing entries.
const base = new TextEncoder().encode('{"messages":[]}').length;

describe('packTurns', () => {
  it('retains whole turns, newest first, within the budget', () => {
    const history = ['user one', 'agent one', 'user two', 'agent two'];
    const budget = base + cost('user two') + cost('agent two');
    expect(packTurns(history, budget, policy)).toEqual({ messages: ['user two', 'agent two'] });
  });

  it('truncates entries and keeps observations reindexed to the retained slice', () => {
    const history: Entry<{ tag: string }>[] = [
      'user one',
      { text: 'agent one', context: { tag: 'o1' } },
      'user two',
      { text: 'agent two', context: { tag: 'o2' } },
    ];
    // Only the second turn fits once its observation payload is priced in.
    const budget =
      base +
      cost('user two') +
      cost('agent two') +
      new TextEncoder().encode(JSON.stringify({ turn: 1, tag: 'o2' })).length +
      ',"observations":[]'.length;
    expect(packTurns(history, budget, policy)).toEqual({
      messages: ['user two', 'agent two'],
      observations: [{ turn: 1, tag: 'o2' }],
    });
  });

  it('keeps the latest request and the newest consecutive event events', () => {
    const history = ['user old', 'agent old', 'user req', 'event dropped', 'event kept'];
    const budget = base + cost('user req') + cost('event kept');
    expect(packTurns(history, budget, policy)).toEqual({ messages: ['user req', 'event kept'] });
  });

  it('keeps the request observation through the tail fallback, reindexed', () => {
    const history: Entry<{ origin: string }>[] = [
      'user old',
      'agent old',
      { text: 'user req', context: { origin: 'today' } },
      'event dropped',
      'event kept',
    ];
    const budget =
      base +
      ',"observations":[]'.length +
      cost('user req') +
      new TextEncoder().encode(JSON.stringify({ origin: 'today', turn: 0 })).length +
      1 +
      cost('event kept');
    expect(packTurns(history, budget, policy)).toEqual({
      messages: ['user req', 'event kept'],
      observations: [{ turn: 0, origin: 'today' }],
    });
  });

  it('never lets a context field named turn shadow the message index', () => {
    const context = { turn: 9, tag: 'x' };
    const history: Entry<{ turn: number; tag: string }>[] = [{ text: 'agent noted', context }, 'user two'];
    const packed = packEntries(history);
    expect(packed.observations).toEqual([{ turn: 0, tag: 'x' }]);
    // turn is reserved: the index wins on the wire and is consumed on restore.
    const restored = unpackTurns<{ turn: number; tag: string }>(packed);
    expect(restored[0]).toEqual({ text: 'agent noted', context: { tag: 'x' } });
  });

  it('accepts an injected measure to price entries in another unit', () => {
    const history = ['user a', 'agent a', 'user b'];
    expect(packTurns(history, 3, { ...policy, measure: () => 1 })).toEqual({ messages: history });
  });

  it('returns empty messages for empty history', () => {
    expect(packTurns([], 100, policy)).toEqual({ messages: [] });
  });
});

describe('unpackTurns', () => {
  it('restores the entry list packTurns encoded, round-tripping contexts', () => {
    const history = [
      'user one',
      { text: 'agent one', context: { orders: [{ product: 'a' }] } },
      'user two',
      'event tap',
    ];
    const packed = packTurns(history, 100000, policy);
    const restored = unpackTurns(packed);
    expect(restored).toEqual(history);
    expect(unpackTurns({ messages: ['user one'] })).toEqual(['user one']);
  });
});

describe('envelope bound', () => {
  it('rejects a budget below the serialized envelope base', () => {
    const base = new TextEncoder().encode('{"messages":[]}').length;
    expect(() => packTurns(['user hi'], base - 1, policy)).toThrow(RangeError);
    expect(packTurns(['user hi'], base, policy)).toEqual({ messages: [] });
  });

  it('keeps observations when reindexed turns grow past single digits', () => {
    const history: Entry<{ tag: string }>[] = [
      'user req',
      ...Array.from({ length: 12 }, (_, i) => ({ text: `event ${i}`, context: { tag: `o${i}` } })),
    ];
    const budget =
      base +
      ',"observations":[]'.length +
      cost('user req') +
      history.slice(1).reduce((sum, entry) => {
        if (typeof entry === 'string') throw new Error('Expected an observation');
        const payload = JSON.stringify({ ...entry.context, turn: history.length });
        return sum + cost(entry.text) + new TextEncoder().encode(payload).length + 1;
      }, 0);
    const packed = packTurns(history, budget, policy);
    expect(packed.messages).toEqual(['user req', ...Array.from({ length: 12 }, (_, i) => `event ${i}`)]);
    expect(packed.observations?.length).toBe(12);
    expect(packed.observations?.[11]).toEqual({ turn: 12, tag: 'o11' });
    expect(new TextEncoder().encode(JSON.stringify(packed)).length).toBeLessThanOrEqual(budget);
  });

  it('reprices retained observations when a candidate turn shifts their indexes', () => {
    // An older 10-message turn is the next candidate after the newest turn;
    // accepting it shifts the retained observation's `turn` from 1 to 11 —
    // a digit of growth that must be priced into the candidate, or the final
    // serialization overflows and every observation is shed.
    const history: Entry<{ tag: string }>[] = [
      ...Array.from({ length: 10 }, (_, i) => `user old ${i}`),
      'user req',
      { text: 'agent reply', context: { tag: 'o' } },
    ];
    const candidates = {
      ...policy,
      startsTurn: (text: string) => text === 'user old 0' || text === 'user req',
    };
    const full = packTurns(history, Number.MAX_SAFE_INTEGER, candidates);
    const budget = new TextEncoder().encode(JSON.stringify(full)).length - 1;
    expect(packTurns(history, budget, candidates)).toEqual({
      messages: ['user req', 'agent reply'],
      observations: [{ turn: 1, tag: 'o' }],
    });
  });

  it('never exceeds the byte budget when the fallback retains tail entries', () => {
    const history = ['user req', 'event kept'];
    const exact = new TextEncoder().encode(JSON.stringify({ messages: ['user req', 'event kept'] })).length;
    // One byte short of both entries — only the request fits.
    expect(packTurns(history, exact - 1, policy)).toEqual({ messages: ['user req'] });
    expect(packTurns(history, exact, policy)).toEqual({ messages: ['user req', 'event kept'] });
  });

  it('charges the observations key to the first retained tail observation', () => {
    // A string request carries no observation — the first retained tail
    // observation pays `,"observations":[...]` itself, so a budget one byte
    // short drops the tail entry instead of silently shedding the context.
    const history: Entry<{ tag: string }>[] = [
      'user old',
      'agent old',
      'user req',
      'agent mid',
      { text: 'event kept', context: { tag: 'o' } },
    ];
    const exact = new TextEncoder().encode(
      JSON.stringify({ messages: ['user req', 'event kept'], observations: [{ tag: 'o', turn: 1 }] }),
    ).length;
    expect(packTurns(history, exact - 1, policy)).toEqual({ messages: ['user req'] });
    expect(packTurns(history, exact, policy)).toEqual({
      messages: ['user req', 'event kept'],
      observations: [{ tag: 'o', turn: 1 }],
    });
  });

  it('keeps the request when only its observation overflows the budget', () => {
    const history: Entry<{ tag: string }>[] = [
      'user old',
      'agent old',
      { text: 'user req', context: { tag: 'x'.repeat(200) } },
    ];
    // The request message fits; request plus observation does not — the
    // observation is dropped rather than the whole history.
    const exact = new TextEncoder().encode(JSON.stringify({ messages: ['user req'] })).length;
    expect(packTurns(history, exact, policy)).toEqual({ messages: ['user req'] });
  });

  it('prices a fallback tail observation at its real output position', () => {
    // The request turn cannot fit whole ('agent mid' is not a tail entry),
    // so the fallback keeps the request plus the newest tail entries. The
    // retained observation lands at turn 1 — estimating it at the full
    // history length would overprice the digit and drop a fitting entry.
    const history: Entry<{ tag: string }>[] = [
      ...Array.from({ length: 7 }, (_, i) => `user old ${i}`),
      'user req',
      'agent mid',
      { text: 'event kept', context: { tag: 'o' } },
    ];
    const exact = new TextEncoder().encode(
      JSON.stringify({ messages: ['user req', 'event kept'], observations: [{ tag: 'o', turn: 1 }] }),
    ).length;
    expect(packTurns(history, exact, policy)).toEqual({
      messages: ['user req', 'event kept'],
      observations: [{ tag: 'o', turn: 1 }],
    });
  });

  it('prices observations through a custom measure in the same unit', () => {
    const history: Entry<{ tag: string }>[] = ['user two', { text: 'agent noted', context: { tag: 'x'.repeat(500) } }];
    const policy = {
      maxTextLength: 100,
      startsTurn: (text: string) => text.startsWith('user'),
      measure: () => 1,
    };
    // The 500-byte observation costs one unit like any other priced payload.
    expect(packTurns(history, 3, policy).observations).toEqual([{ turn: 1, tag: 'x'.repeat(500) }]);
  });
});

it('retains an observation-bearing request priced at its real envelope size', () => {
  const request = { text: 'user req', context: { tag: 'x' } };
  const history: Entry<{ tag: string }>[] = [request, 'discard '.repeat(50), ...Array(8).fill('older'), 'event kept'];
  // The exact serialized envelope for retaining just the request.
  const budget = new TextEncoder().encode(
    JSON.stringify({ messages: ['user req'], observations: [{ tag: 'x', turn: 0 }] }),
  ).length;
  expect(packTurns(history, budget, policy)).toEqual({
    messages: ['user req'],
    observations: [{ tag: 'x', turn: 0 }],
  });
});

it('budgets exact UTF-8 bytes when shifted observation turn indexes cross 2-digit and 3-digit boundaries', () => {
  const history: Entry<{ tag: string }>[] = [];
  for (let i = 0; i < 60; i++) {
    history.push('user ' + i);
    history.push({ text: 'reply ' + i, context: { tag: 'obs-' + i } });
  }
  const full = {
    messages: history.map(entry => (typeof entry === 'string' ? entry : entry.text)),
    observations: history.flatMap((entry, turn) => (typeof entry === 'string' ? [] : [{ ...entry.context, turn }])),
  };
  const exactBudget = new TextEncoder().encode(JSON.stringify(full)).length;
  const packed = packTurns(history, exactBudget, policy);
  expect(packed).toEqual(full);
  const tighter = packTurns(history, exactBudget - 1, policy);
  expect(tighter.messages.length).toBe(history.length - 2);
  expect(new TextEncoder().encode(JSON.stringify(tighter)).length).toBeLessThanOrEqual(exactBudget - 1);
  expect(tighter.observations?.length).toBe(59);
});

it('keeps recent evidence when shifting its turn changes the serialized context', () => {
  const context = {
    toJSON(this: { turn: number }) {
      return { turn: this.turn, tag: this.turn === 3 ? 'x'.repeat(200) : 'ok' };
    },
  };
  const history = ['user 1', 'reply', 'user 2', { text: 'answer', context }];
  expect(JSON.parse(JSON.stringify(packTurns(history, 110, policy)))).toEqual({
    messages: ['user 2', 'answer'],
    observations: [{ turn: 1, tag: 'ok' }],
  });
});
