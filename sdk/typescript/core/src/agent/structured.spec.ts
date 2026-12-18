import { it, expect, vi } from 'vitest';
import { createStructuredAssistant, estimateStructuredTokens } from './structured.js';
import { planCompaction, resumeMemory } from '../context/index.js';
import type { StructuredStep } from './structured.js';
import type { StructuredTransport, JevDecision } from '../providers/contract.js';

async function draftTurn({
  maxTurnTokens,
  maxSteps,
  cancel,
  correction = 'retry',
}: { correction?: string; maxTurnTokens?: number; maxSteps?: number; cancel?: AbortController } = {}) {
  const models = { routine: 'small', reasoning: 'medium', advanced: 'large' };
  const verdicts = ['accept', correction, 'accept'];
  const jev: JevDecision = async ({ questions }) => {
    const key = questions.difficulty ? 'difficulty' : 'review';
    return {
      tokens: 2,
      answers: {
        [key]: { type: 'choice', choice: key === 'difficulty' ? 'routine' : verdicts.shift(), confidence: 1 },
      },
    };
  };
  const draft = { name: 'draft', description: 'write', parameters: {} };
  const parse = vi.fn((args: unknown) => String(args));
  const execute = vi.fn(async (_call: unknown, { compose }: StructuredStep) => compose([{ stock: 3 }], draft, parse));
  const transport: StructuredTransport = async ({ model, tools }) => {
    if (tools[0]!.name === draft.name) cancel?.abort();
    return {
      status: 'calls',
      tokens: 10,
      calls: [{ name: tools[0]!.name, args: model === 'small' ? '5' : '3' }],
    };
  };
  const settle = vi.fn();
  const result = await createStructuredAssistant<string>({
    models,
    maxTurnTokens,
    maxSteps,
    transport,
    jev,
    context: {},
    prepare: () => ({
      tools: [{ name: 'stock', description: 'lookup', parameters: {}, execute }],
      input: [],
    }),
    exhausted: () => '',
    unavailable: () => '',
    settle,
  }).ask('stock?', cancel?.signal);
  return { result, execute, settle, parse };
}

it('regenerates prose against the same evidence without replaying the tool', async () => {
  const { result, execute, settle } = await draftTurn();
  expect(result.reply).toBe('3');
  expect(execute).toHaveBeenCalledOnce();
  expect(result.usage.totalTokens).toBe(38);
  expect(settle.mock.calls).toEqual([[result.usage]]);
  expect(result.usage.calls.filter(s => s.stage === 'generate').map(s => s.model)).toEqual([
    'small',
    'small',
    'medium',
  ]);
});

it('stops after a nested draft crosses the limit and settles all its tokens', async () => {
  const { result, execute, settle } = await draftTurn({ maxTurnTokens: 15 });
  expect(result.reply).toBe('');
  expect(result.usage).toMatchObject({ totalTokens: 24, budgetStopped: true });
  expect(execute).toHaveBeenCalledOnce();
  expect(settle.mock.calls).toEqual([[result.usage]]);
});

it('never retries a terminal draft without required evidence', async () => {
  const { result, execute, parse } = await draftTurn({ correction: 'lookup' });
  expect(result.reply).toBe('');
  expect(execute).toHaveBeenCalledOnce();
  expect(parse).toHaveBeenCalledOnce();
});

it('counts the initial tool selection against the draft retry limit', async () => {
  const { result, execute, parse } = await draftTurn({ maxSteps: 2 });
  expect(result.reply).toBe('');
  expect(execute).toHaveBeenCalledOnce();
  expect(parse).toHaveBeenCalledOnce();
  expect(result.usage.totalTokens).toBe(26);
});

it('charges a cancelled draft without passing it to the parser or reviewer', async () => {
  const { result, parse, settle } = await draftTurn({ cancel: new AbortController() });
  expect(result.reply).toBe('');
  expect(parse).not.toHaveBeenCalled();
  expect(result.usage.totalTokens).toBe(24);
  expect(settle.mock.calls).toEqual([[result.usage]]);
});

it('never advances a missing boundary and only folds complete turns before the tail', () => {
  const turns = Array.from({ length: 12 }, (_, i) => ({ id: String(i), text: 'turn ' + i }));
  const checkpoint = { through: '2', summary: 'updated' };
  const plan = planCompaction(turns, checkpoint);
  expect(plan.batch).toEqual({
    through: '8',
    ids: turns.slice(3, 9).map(t => t.id),
    turns: turns.slice(3, 9).map(t => t.text),
  });
  expect(plan.pending).toEqual(turns.slice(9));
  expect(planCompaction(turns.slice(3), checkpoint)).toEqual({ pending: turns.slice(-3), incomplete: true });
  const retry = resumeMemory(plan);
  expect(retry.batch).toBeUndefined();
  expect(retry.pending).toEqual(turns.slice(3));
  expect(retry.checkpoint).toEqual(checkpoint);
  expect(retry.pending?.map(row => row.text)).toEqual(turns.slice(3).map(row => row.text));
  expect(resumeMemory(retry)).toEqual(retry);
  const accepted = resumeMemory(plan, { through: '8', summary: 'accepted' });
  expect(accepted.pending).toEqual(turns.slice(9));
});

it('reserves for the configured step limit and only includes compaction when a batch is planned', () => {
  const first = { input: ['Confirm'], tools: [] };
  const options = { maxOutputTokens: 100 };
  const estimate = estimateStructuredTokens(first, options);
  expect(estimate).toBe(2 * estimateStructuredTokens(first, { ...options, maxSteps: 1 }));
  const memory = { batch: { through: '1', turns: ['older'] } };
  expect(estimateStructuredTokens(first, { ...options, memory })).toBeGreaterThan(estimate);
  expect(() => estimateStructuredTokens(first, { ...options, maxSteps: 0 })).toThrow(RangeError);
});
