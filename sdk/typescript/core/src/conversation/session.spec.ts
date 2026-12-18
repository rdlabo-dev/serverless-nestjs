import { describe, expect, it } from 'vitest';
import { createAssistant, openSession } from './session.js';
import type { Inference, TurnTool } from '../loop/turn.js';

interface Ctx {
  flag: boolean;
}
interface Obs {
  seen: string[];
}
type Reply = { message: string };

const toolDef = (name: string, reply: string): TurnTool<Ctx, Reply> => ({
  terminal: true,
  name,
  description: name,
  parameters: { type: 'object', properties: {} },
  execute: async () => ({ message: reply }),
});

const infer = (inference: Inference) => async () => inference;
const options = {
  maxSteps: 2,
  context: () => ({ flag: true }),
  infer: infer({ status: 'calls', tokens: 0, calls: [{ name: 'do', args: {} }] }),
  usage: () => {},
  answer: (value: unknown) => ({ message: String(value) }),
  unavailable: () => ({ message: 'down' }),
  exhausted: () => ({ message: 'retry' }),
};

describe('openSession', () => {
  it('restores entries from the packed envelope', async () => {
    const session = openSession<Obs, Reply>(
      {},
      {
        messages: ['User hi', 'Assistant hello'],
        observations: [{ turn: 0, seen: ['a'] }],
      },
    );
    expect(session.entries).toEqual([{ text: 'User hi', context: { seen: ['a'] } }, 'Assistant hello']);
    await session.send(undefined, {
      ...options,
      query: () => ({ tools: [toolDef('do', 'done')] }),
    });
    expect(session.items.map(({ kind }) => kind)).toEqual(['call', 'output']);
  });

  it('encodes user text and the reply as entries on send', async () => {
    const session = createAssistant<Obs, Reply>({
      encode: { user: text => `User ${text}`, reply: reply => `Assistant ${reply.message}` },
    }).open();
    const reply = await session.send('hi', {
      ...options,
      query: () => ({ tools: [toolDef('do', 'done')] }),
    });
    expect(reply).toEqual({ message: 'done' });
    expect(session.entries).toEqual(['User hi', 'Assistant done']);
    expect(session.state()).toEqual({ messages: ['User hi', 'Assistant done'] });
  });

  it('defaults the user entry to the raw text without an encode policy', async () => {
    const session = createAssistant<Obs, Reply>({}).open(['Assistant earlier']);
    await session.send('hi', { ...options, query: () => ({ tools: [toolDef('do', 'x')] }) });
    expect(session.entries).toEqual(['Assistant earlier', 'hi']);
  });

  it('round-trips entries through state and reopen', async () => {
    const assistant = createAssistant<Obs, Reply>({
      encode: { user: text => `User ${text}`, reply: r => `Assistant ${r.message}` },
    });
    const session = assistant.open();
    await session.send('hi', { ...options, query: () => ({ tools: [toolDef('do', 'done')] }) });
    const restored = assistant.open(session.state());
    expect(restored.entries).toEqual(['User hi', 'Assistant done']);
  });

  it('keeps context through state for re-opened sessions', async () => {
    const session = openSession<Obs, Reply>({}, [{ text: 'Assistant counted', context: { seen: ['milk'] } }]);
    expect(session.state()).toEqual({
      messages: ['Assistant counted'],
      observations: [{ turn: 0, seen: ['milk'] }],
    });
  });

  it('packs under a budget with the assistant pack policy', async () => {
    const session = createAssistant<Obs, Reply>({
      pack: {
        maxTextLength: 1000,
        startsTurn: text => text.startsWith('User '),
      },
    }).open(['User one', 'Assistant one', 'User two', 'Assistant two']);
    const packed = session.pack(20);
    expect(packed.messages.length).toBeLessThan(4);
  });
});

describe('turn boundaries', () => {
  it('resets the trajectory at the start of each send', async () => {
    const session = createAssistant<Obs, Reply>({}).open();
    await session.send('one', { ...options, query: () => ({ tools: [toolDef('do', 'first')] }) });
    expect(session.items.map(({ kind }) => kind)).toEqual(['call', 'output']);
    await session.send('two', { ...options, query: () => ({ tools: [toolDef('do', 'second')] }) });
    expect(session.items.map(({ kind }) => kind)).toEqual(['call', 'output']);
  });

  it('skips the user entry when encode.user returns undefined', async () => {
    const session = createAssistant<Obs, Reply>({
      encode: { user: () => undefined },
    }).open(['Assistant earlier']);
    await session.send('ignored', { ...options, query: () => ({ tools: [toolDef('do', 'x')] }) });
    expect(session.entries).toEqual(['Assistant earlier']);
  });
});

describe('send boundaries', () => {
  it('skips the reply entry when encode.reply returns undefined', async () => {
    const session = createAssistant<Obs, Reply>({
      encode: { user: text => `User ${text}`, reply: () => undefined },
    }).open();
    await session.send('hi', { ...options, query: () => ({ tools: [toolDef('do', 'done')] }) });
    expect(session.entries).toEqual(['User hi']);
  });

  it('serializes concurrent sends so entries and the trajectory stay ordered', async () => {
    const session = createAssistant<Obs, Reply>({
      encode: { user: text => `User ${text}`, reply: r => `Assistant ${r.message}` },
    }).open();
    const gates: (() => void)[] = [];
    const infer = async () => {
      await new Promise<void>(resolve => gates.push(resolve));
      return { status: 'calls' as const, calls: [{ name: 'do', args: {} }], tokens: 1 };
    };
    const first = session.send('one', {
      ...options,
      infer,
      query: () => ({ tools: [toolDef('do', 'first')] }),
    });
    const second = session.send('two', {
      ...options,
      infer,
      query: () => ({ tools: [toolDef('do', 'second')] }),
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    gates[0]!();
    await first;
    await new Promise(resolve => setTimeout(resolve, 0));
    gates[1]!();
    await second;
    expect(session.entries).toEqual(['User one', 'Assistant first', 'User two', 'Assistant second']);
    expect(session.items.map(({ kind }) => kind)).toEqual(['call', 'output']);
  });

  it('throws when pack is used without the pack policy', () => {
    const session = createAssistant<Obs, Reply>({}).open(['user hi']);
    expect(() => session.pack(100)).toThrow('pack policy');
  });
});
