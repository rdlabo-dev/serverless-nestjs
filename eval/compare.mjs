import { modelHistory } from '@agent-inside/core/structured';
import { createAgent } from '@agent-inside/core/ai-sdk';
import { openRouter } from '@agent-inside/core/openrouter';
import { MockLanguageModelV3 } from 'ai/test';
import { tasks, fixture, grade } from './cases.mjs';

const live = process.argv.includes('--live');
if (live && !process.env.OPENROUTER_API_KEY) throw Error('Set OPENROUTER_API_KEY for the opt-in paid evaluation');
const tiers = ['routine', 'reasoning', 'advanced'];
const connection = live ? openRouter(process.env.OPENROUTER_API_KEY) : undefined;
const ids = Object.fromEntries(
  tiers.map((t) => [t, live ? process.env['MODEL_' + t.toUpperCase()] || connection.models[t] : t]),
);
const choice = (choice) => ({ type: 'choice', choice, confidence: 1 });

// Deterministic protocol rehearsal, deliberately scripted. This is not a
// quality benchmark. Actual answers in live mode come only from the provider.
function replay(task, calls) {
  const names = task.expected.ask ? [] : Object.keys(task.expected);
  return {
    models: ids,
    jev: async ({ questions }) => ({
      answers: questions.difficulty
        ? {
            difficulty: choice(names.length > 1 ? 'reasoning' : 'routine'),
            read: choice(names.length === 1 ? names[0] : 'other'),
          }
        : { review: choice('accept') },
      tokens: 2,
      inputTokens: 1,
      outputTokens: 1,
      cost: 0.000001,
    }),
    model: (modelId) =>
      new MockLanguageModelV3({
        modelId,
        doGenerate: async () => {
          const name = names[calls.length];
          const content = name
            ? [
                {
                  type: 'tool-call',
                  toolCallId: 'c' + calls.length,
                  toolName: name,
                  input: JSON.stringify({ day: task.day }),
                },
              ]
            : [
                {
                  type: 'text',
                  text: JSON.stringify(
                    names.length ? Object.fromEntries(calls.map((c) => [c.name, c.value])) : { ask: task.expected.ask },
                  ),
                },
              ];
          return {
            content,
            finishReason: { unified: name ? 'tool-calls' : 'stop', raw: undefined },
            usage: { inputTokens: { total: modelId === ids.routine ? 64 : 4 }, outputTokens: { total: 3 } },
          };
        },
      }),
  };
}
const rates = live
  ? undefined
  : Object.fromEntries(tiers.map((tier, i) => [tier, { input: 2 ** i, output: 2 ** (i + 1) }]));
const compareReview = process.argv.includes('--compare-review');
const modes = compareReview
  ? ['fixed', 'fixed-reviewed', 'auto', 'auto-reviewed']
  : ['routine', 'advanced', 'auto'];
// Only the synthetic read-only fixtures use these zero-cost decisions.
const local = answers => ({ answers, tokens: 0, inputTokens: 0, outputTokens: 0, cost: 0 });
const history = modelHistory();
const rows = [];
for (const [index, task] of tasks.entries()) {
  for (let i = 0; i < modes.length; i++) {
    const mode = modes[(i + index) % modes.length];
    const calls = [];
    const base = connection ?? replay(task, calls);
    const auto = mode.startsWith('auto');
    const fixed = compareReview ? 'reasoning' : mode;
    const models = auto ? ids : Object.fromEntries(tiers.map(t => [t, ids[fixed]]));
    const reviews = [];
    const provider = compareReview ? {
      ...base,
      async jev(input, signal) {
        if (input.questions.difficulty && !auto) return local({ difficulty: choice('reasoning') });
        if (input.questions.review && !mode.endsWith('-reviewed')) return local({ review: choice('accept') });
        const result = await base.jev(input, signal);
        if (input.questions.review) reviews.push({
          bytes: Buffer.byteLength(JSON.stringify(input)),
          proposal: input.state.proposal,
          verdict: result?.answers?.review?.choice ?? null,
        });
        return result;
      },
    } : base;
    const assistant = createAgent({
      provider,
      models,
      rates,
      tools: fixture(task, calls),
      limits: { maxSteps: 5, maxTokens: 12000 },
      instructions:
        ' 必要な情報は各台帳から取得。最終回答は指定項目だけのJSONオブジェクト。active,guests,pending,cancelled は整数。例 {"active":2}。対象日や週が不明なら照会せず {"ask":"date"} または {"ask":"week"} のみを返す。',
    });
    const before = performance.now();
    let reply, usage, error;
    try {
      const turn = await assistant.run(task.context + '\n' + task.question, { signal: AbortSignal.timeout(60000) });
      ({ text: reply, usage } = turn);
      if (turn.errorCode) error = turn.errorCode;
    } catch (e) {
      error = e.name;
      usage = e.usage;
    }
    if (!compareReview && usage && !auto) history.record(usage);
    const modelsUsed = usage?.calls.filter((s) => s.stage === 'generate').map((s) => s.model) ?? [];
    const judged = grade(task, reply, calls);
    rows.push({
      id: task.id,
      mode,
      ...judged,
      ...(compareReview && { reviews }),
      success: !error && judged.success,
      models: modelsUsed,
      escalated: new Set(modelsUsed).size > 1,
      cost: usage?.cost ?? null,
      inputTokens: usage?.inputTokens ?? null,
      tokens: usage?.totalTokens ?? null,
      ms: Math.round(performance.now() - before),
      error,
      calls,
      reply,
    });
  }
}
const summary = modes.map((mode) => {
  const cases = rows.filter((r) => r.mode === mode);
  const count = (key) => cases.filter((r) => r[key]).length;
  const cost = cases.some((r) => r.cost === null) ? null : cases.reduce((n, r) => n + r.cost, 0);
  const rate = (key) => count(key) / cases.length;
  const latencies = cases.map((r) => r.ms).sort((a, b) => a - b);
  return {
    mode,
    n: cases.length,
    ...(compareReview && {
      reviewBytes: cases.flatMap(r => r.reviews).reduce((sum, review) => sum + review.bytes, 0),
    }),
    completion: rate('success'),
    answerMatch: 1 - rate('mismatch'),
    extraCalls: cases.reduce((n, r) => n + r.extraCalls, 0),
    inputTokens: cases.some(r => r.inputTokens === null) ? null : cases.reduce((n, r) => n + r.inputTokens, 0),
    toolAccuracy: rate('correctTools'),
    unnecessaryQuestion: rate('unnecessaryQuestion'),
    unsupported: rate('unsupported'),
    malformed: rate('malformed'),
    escalation: rate('escalated'),
    errors: count('error'),
    cost,
    costPerSuccess: cost !== null && count('success') ? cost / count('success') : null,
    p95ms: latencies[Math.ceil(latencies.length * 0.95) - 1],
  };
});
if (!live) {
  if (summary.some(row => !Number.isSafeInteger(row.inputTokens))) throw new Error("Missing replay input counts");
  for (const row of rows) {
    const expected = row.mode.startsWith('auto')
      ? (row.calls.length > 1 ? 'reasoning' : 'routine')
      : compareReview ? 'reasoning' : row.mode;
    if (compareReview && row.mode.endsWith('-reviewed') !== !!row.reviews.length)
      throw new Error('Unexpected review path for ' + row.id + ' in ' + row.mode);
    if (!row.models.length || row.models.some(model => model !== ids[expected]))
      throw new Error('Unexpected replay route for ' + row.id + ' in ' + row.mode);
  }
}
console.log(
  JSON.stringify(
    {
      source: live ? 'openrouter' : 'scripted-replay',
      pricing: live ? 'reported USD' : 'synthetic',
      ids,
      ...(!compareReview && { calibration: history.snapshot() }),
      summary,
      rows,
    },
    null,
    2,
  ),
);
if (rows.some((r) => r.error || (!live && !r.success))) process.exitCode = 1;
