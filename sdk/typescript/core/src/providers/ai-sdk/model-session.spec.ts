import { managedRuntime } from './managed.js';
import { Observation } from '../../conversation/observation.js';
import { APICallError } from 'ai';
import { MockLanguageModelV3 } from 'ai/test';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createAgent, tool, ToolKind } from '../../index.js';
import type { JevDecision } from '../../types/provider.js';
import { aiSdk } from './agent.js';

function call(toolName: string, args: object, toolCallId = 'same') {
  return { type: 'tool-call' as const, toolCallId, toolName, input: JSON.stringify(args) };
}

function generation(output: string | ReturnType<typeof call>[]) {
  const text = typeof output === 'string';
  return {
    content: text ? [{ type: 'text' as const, text: output }] : output,
    finishReason: { unified: text ? ('stop' as const) : ('tool-calls' as const), raw: undefined },
    usage: {
      inputTokens: { total: 2, noCache: 2, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 1, text: 1, reasoning: 0 },
    },
    warnings: [],
  };
}

const accept: JevDecision = async ({ questions }) => {
  const key = questions.difficulty ? 'difficulty' : 'review';
  return {
    tokens: 1,
    answers: { [key]: { type: 'choice', choice: key === 'difficulty' ? 'routine' : 'accept', confidence: 1 } },
  };
};

it('resolves the second item after restoring a thread with reused call IDs and omitted evidence', async () => {
  const wines = [
    { id: 'w1', name: 'Morey-Saint-Denis', internalSku: 'SKU-001' },
    { id: 'w2', name: 'Chambolle-Musigny', internalSku: 'SKU-002' },
    { id: 'w3', name: 'Gevrey-Chambertin', internalSku: 'SKU-003' },
  ];
  const search = vi.fn(async ({ q }: { q: string }) => (q === 'first' ? [] : wines));
  const details = vi.fn(async ({ id }: { id: string }) => 'details:' + id);
  let retained: unknown;
  let restored = '';
  let step = 0;
  const model = new MockLanguageModelV3({
    async doGenerate({ prompt }) {
      step++;
      if (step <= 2) return generation([call('searchWines', { q: step === 1 ? 'first' : 'second' })]);
      if (step === 3) return generation('I found two wines.');
      if (step === 4) {
        const prior = prompt.find(message => message.role === 'assistant');
        const text = prior?.content.find(part => part.type === 'text');
        if (!text) throw new Error('Missing retained evidence');
        restored = text.text;
        const { tools } = JSON.parse(restored);
        retained = tools;
        const presented = tools[0].result;
        return generation([call('getWineDetails', { id: presented[1].id })]);
      }
      return generation('Chambolle-Musigny');
    },
  });
  const agent = createAgent({
    model: aiSdk({ models: { routine: model, reasoning: model, advanced: model }, jev: accept }),
    tools: {
      searchWines: {
        tool: tool({
          kind: ToolKind.Read,
          description: 'Wine lookup',
          inputSchema: z.strictObject({ q: z.string() }),
          execute: search,
        }),
        retain(result: unknown) {
          const rows = result as typeof wines;
          return rows.length ? rows.slice(0, 2).map(({ id, name }) => ({ id, name })) : undefined;
        },
        references: (result: unknown) => (result as typeof wines).map(({ internalSku }) => internalSku),
      },
      getWineDetails: tool({
        kind: ToolKind.Read,
        description: 'Wine details',
        inputSchema: z.strictObject({ id: z.string() }),
        execute: details,
      }),
    },
  });
  const first = await agent.run('Find two wines');
  expect(first.text).toBe('I found two wines.');
  expect(search.mock.calls.map(([input]) => input.q)).toEqual(['first', 'second']);
  const next = await agent.resumeThread(first.threadId).run('Tell me about the second wine');
  expect(next.text).toBe('Chambolle-Musigny');
  expect(details.mock.calls).toEqual([[{ id: 'w2' }, expect.anything()]]);
  expect(retained).toMatchObject([{ args: { q: 'second' }, result: [{ id: 'w1' }, { id: 'w2' }] }]);
  expect(restored).not.toMatch(/w3|SKU-/);
});

it.each(
  [
    [call('search', { q: 'a' }, 'a'), call('search', { q: 'b' }, 'b')],
    [call('search', { q: 1 })],
    [call('missing', {})],
  ].map(calls => ({ calls })),
)('does not execute invalid or unrequested batches $calls', async ({ calls }) => {
  const execute = vi.fn(async () => 'unexpected');
  const model = new MockLanguageModelV3({ doGenerate: async () => generation(calls) });
  const agent = createAgent({
    model: aiSdk({ models: { routine: model, reasoning: model, advanced: model }, jev: accept }),
    tools: {
      search: tool({
        kind: ToolKind.Read,
        description: 'Wine lookup',
        inputSchema: z.strictObject({ q: z.string() }),
        execute,
      }),
    },
  });
  const result = await agent.run('Search', { limits: { maxSteps: 2 } });
  expect(result.finishReason).not.toBe('completed');
  expect(model.doGenerateCalls.length).toBeGreaterThan(0);
  expect(model.doGenerateCalls.length).toBeLessThanOrEqual(2);
  expect(execute).not.toHaveBeenCalled();
});

it('prevents hidden SDK retries after a retryable model failure', async () => {
  const failure = new APICallError({
    message: 'busy',
    url: 'https://example.test',
    requestBodyValues: {},
    statusCode: 503,
    isRetryable: true,
    responseHeaders: { 'retry-after': '0' },
  });
  const doGenerate = vi.fn().mockRejectedValue(failure);
  const model = new MockLanguageModelV3({ doGenerate });
  const agent = createAgent({
    model: aiSdk({ models: { routine: model, reasoning: model, advanced: model }, jev: accept }),
  });
  const result = await agent.run('Find a wine', { limits: { maxRetries: 0 } });
  expect(result.errorCode).toBe('unavailable');
  expect(doGenerate).toHaveBeenCalledOnce();
});

it('keeps rejected drafts out of later generations and reviews', async () => {
  const drafts = ['unseen-first', 'unseen-second', 'Current booking: 3'];
  const prompts: unknown[] = [];
  const reviews: unknown[] = [];
  const model = new MockLanguageModelV3({
    async doGenerate({ prompt }) {
      prompts.push(prompt);
      return generation(drafts[prompts.length - 1]!);
    },
  });
  const jev: JevDecision = async input => {
    if (input.questions.difficulty) return accept(input);
    reviews.push(input.state);
    return {
      tokens: 1,
      answers: { review: { type: 'choice', choice: reviews.length === 3 ? 'accept' : 'retry', confidence: 1 } },
    };
  };
  const result = await managedRuntime({
    provider: { models: { routine: model, reasoning: model, advanced: model }, jev },
  }).run('Wait', {
    observation: Object.assign(new Observation(), { reviewAnswers: true }),
    signal: new AbortController().signal,
  });
  expect(result.reply).toBe(drafts[2]);
  expect(result.trace.flatMap(row => (row.stage === 'generate' ? [row.verdict] : []))).toEqual([
    'retry',
    'retry',
    'accept',
  ]);
  expect(prompts).toHaveLength(3);
  expect(reviews).toHaveLength(3);
  for (const [index, draft] of drafts.slice(0, 2).entries()) {
    expect(JSON.stringify(prompts)).not.toContain(draft);
    expect(JSON.stringify(reviews[index])).toContain(draft);
    expect(JSON.stringify(reviews.slice(index + 1))).not.toContain(draft);
  }
});
