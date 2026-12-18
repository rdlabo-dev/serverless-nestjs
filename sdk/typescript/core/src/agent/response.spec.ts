import { createAgent, tool, ToolKind } from '../index.js';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { StructuredTransport, JevDecision } from '../types/provider.js';

const models = { routine: 'small', reasoning: 'medium', advanced: 'large' };
const jev: JevDecision = async ({ questions }) => {
  const key = questions.difficulty ? 'difficulty' : 'review';
  return {
    answers: {
      [key]: { type: 'choice', choice: key === 'difficulty' ? 'routine' : 'accept', confidence: 1 },
    },
    tokens: 1,
  };
};

it('allows a previously rejected read after new evidence justifies it', async () => {
  const seen: string[] = [];
  const stock = tool({
    kind: ToolKind.Read,
    description: 'Stock',
    inputSchema: z.object({ sku: z.string() }),
    execute({ sku }) {
      seen.push(sku);
      return { sku };
    },
  });
  const proposals = ['white', 'red', 'white'];
  const transport: StructuredTransport = async () => ({
    status: 'calls',
    tokens: 1,
    calls: [
      proposals.length
        ? { name: 'stock', args: { sku: proposals.shift() } }
        : { name: 'answer_question', args: { message: 'both' } },
    ],
  });
  const decide = vi
    .fn(jev)
    .mockResolvedValueOnce({
      tokens: 1,
      answers: { difficulty: { type: 'choice', choice: 'routine', confidence: 1 } },
    })
    .mockResolvedValueOnce({
      tokens: 1,
      answers: { review: { type: 'choice', choice: 'arguments', confidence: 1 } },
    });
  const assistant = createAgent({ model: { models, jev: decide, transport }, tools: { stock } });
  expect((await assistant.run('compare both')).text).toBe('both');
  expect(seen).toEqual(['red', 'white']);
});

it('keeps the complete oversized turn until every summary fragment passes review', async () => {
  const long = '🍎★'.repeat(3100);
  const messages = [long, 'answer', 'q1', 'a1', 'q2', 'a2', 'q3', 'a3'];
  let state: import('../context/conversation.js').Conversation = {
    history: { messages },
    recent: messages.slice(-6),
  };
  const conversations = {
    load: async () => JSON.stringify({ schemaVersion: 1, state }),
    async save(_key: string, value: string) {
      state = JSON.parse(value).state;
    },
  };
  const sources: string[] = [];
  let reject = true;
  const decide: JevDecision = async input => {
    if (reject && input.state.summary === 'part2') {
      reject = false;
      return { tokens: 1, answers: { review: { type: 'choice', choice: 'retry', confidence: 1 } } };
    }
    return jev(input);
  };
  const transport: StructuredTransport = async ({ required, input }) => {
    if (required === 'save_summary') {
      const source = JSON.parse((input[1] as { content: string }).content);
      if (sources.length) expect(source.previous).toBe('part1');
      sources.push(...source.turns);
      return {
        status: 'calls',
        tokens: 1,
        calls: [{ name: required, args: { summary: 'part' + sources.length } }],
      };
    }
    expect(JSON.stringify(input)).not.toContain(long);
    return { status: 'calls', tokens: 1, calls: [{ name: 'answer_question', args: { message: 'ok' } }] };
  };
  const assistant = createAgent({ model: { models, jev: decide, transport } })
    .threads({ conversations })
    .resumeThread(crypto.randomUUID(), { scope: ['owner'] });
  const first = await assistant.run('next');
  expect(first.usage.calls.filter(row => row.stage === 'compact')).toHaveLength(2);
  expect(state.checkpoint).toBeUndefined();
  expect(state.pending?.[0]).toBe(long);
  expect(sources.join('')).toEqual(JSON.stringify({ user: long, assistant: 'answer' }));
  sources.length = 0;
  const second = await assistant.run('again');
  expect(second.usage.totalTokens).toBe(7);
  expect(state.checkpoint).toEqual({ through: '1', summary: 'part2' });
  expect(state.pending).not.toContain(long);
  expect(state.recent).toEqual(['q3', 'a3', 'next', 'ok', 'again', 'ok']);
});

it.each([-5, NaN, Infinity, 0.5])('stops on invalid classifier usage %s and blocks a new reservation', async tokens => {
  const transport = vi.fn<StructuredTransport>(async () => ({
    status: 'calls',
    tokens: 1,
    calls: [{ name: 'answer_question', args: { message: 'ok' } }],
  }));
  const decide = vi.fn(jev).mockResolvedValueOnce({ tokens, answers: {} });
  const assistant = createAgent({ model: { models, jev: decide, transport } });
  const budget = { limitTokens: 5 };
  const failed = await assistant.run('invalid', { budget });
  expect(failed.toResponse().status).toBe(503);
  expect(failed.usage.totalTokens).toBeNull();
  expect(failed.usage.calls[0]?.usageStatus).toBe('unknown');
  expect(transport).not.toHaveBeenCalled();
  const next = await assistant.run('retry', { budget });
  expect(next.toResponse().status).toBe(429);
  expect(decide).toHaveBeenCalledOnce();
  expect(transport).not.toHaveBeenCalled();
});

it.each(['stock', 'other'])('drafts after a repeated completed lookup with route %s', async route => {
  const routed = route === 'stock';
  const { ReplyTool } = await import('../structured.js');
  const lookup = vi.fn(() => ({ count: 17 }));
  const stock = tool({ kind: ToolKind.Read, description: 'Stock', inputSchema: z.strictObject({}), execute: lookup });
  const choice = (choice: string) => ({ type: 'choice', choice, confidence: 1 });
  const reviewed: unknown[] = [];
  const decide: JevDecision = async ({ questions, state }) => {
    if (questions.difficulty) return { tokens: 1, answers: { difficulty: choice('routine'), read: choice(route) } };
    const proposal = state.proposal as { answer?: string };
    reviewed.push(proposal.answer);
    return { tokens: 1, answers: { review: choice(proposal.answer === '11' ? 'retry' : 'accept') } };
  };
  const read = { name: 'stock', args: {} };
  const answer = (message: string) => ({ name: ReplyTool.Answer, args: { message } });
  const script = routed ? [read, read, answer('17')] : [read, answer('11'), read, answer('17')];
  const transport = vi.fn<StructuredTransport>(async () => ({
    status: 'calls',
    tokens: 1,
    calls: [script.shift()!],
  }));
  const assistant = createAgent({
    model: { models, jev: decide, transport },
    tools: { stock },
  });
  const result = await assistant.run('stock?');
  expect(result.text).toBe('17');
  expect(lookup).toHaveBeenCalledOnce();
  expect(reviewed).toEqual(routed ? [undefined, '17'] : [undefined, '11', '17']);
  const queries = transport.mock.calls.map(([q]) => q);
  expect(queries.at(-2)!.tools.map(tool => tool.name)).toContain('stock');
  expect(queries.at(-1)!.tools.map(tool => tool.name)).not.toContain('stock');
  expect(queries.at(-1)!.input).toContainEqual({
    role: 'user',
    content: JSON.stringify({ evidence: [{ ...read, result: { count: 17 } }] }),
  });
});
