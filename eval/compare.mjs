import { readChoice } from '@agent-inside/core/experimental/agent';
import { modelHistory } from '@agent-inside/core/structured';
import { createAgent } from '@agent-inside/core/ai-sdk';
import { openRouter } from '@agent-inside/core/openrouter';
import { wrapLanguageModel } from 'ai';
import { parseArgs } from 'node:util';
import { tasks, fixture, grade, instructions } from './cases.mjs';

const { values: { live, 'compare-review': compareReview } } = parseArgs({
  options: { live: { type: 'boolean' }, 'compare-review': { type: 'boolean' } },
});
if (live && !process.env.OPENROUTER_API_KEY) throw Error('Set OPENROUTER_API_KEY for the opt-in paid evaluation');
const tiers = ['routine', 'reasoning', 'advanced'];
const offline = live ? undefined : await import('./replay.mjs');
const connection = live ? openRouter(process.env.OPENROUTER_API_KEY) : undefined;
const ids = offline?.ids ?? Object.fromEntries(
  tiers.map(t => [t, process.env['MODEL_' + t.toUpperCase()] || connection.models[t]]),
);
const choice = choice => ({ type: 'choice', choice, confidence: 1 });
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
    const base = connection ?? offline.replay(offline.script(task, calls));
    const auto = mode.startsWith('auto');
    const fixed = compareReview ? 'reasoning' : mode;
    const models = auto ? ids : Object.fromEntries(tiers.map(t => [t, ids[fixed]]));
    const reviews = [];
    const proposals = [];
    const rejections = [];
    const provider = {
      ...base,
      model: id => wrapLanguageModel({
        model: base.model(id),
        middleware: {
          specificationVersion: 'v3',
          async wrapGenerate({ doGenerate }) {
            // Keep a slot for failed attempts so later events retain their generation number.
            const index = proposals.push(null) - 1;
            const result = await doGenerate();
            proposals[index] = result.content.filter(c => c.type === 'tool-call')
              .map(c => ({ name: c.toolName, input: c.input }));
            return result;
          },
        },
      }),
      async jev(input, signal) {
        if (compareReview && input.questions.difficulty && !auto) return local({ difficulty: choice('reasoning') });
        if (compareReview && input.questions.review && !mode.endsWith('-reviewed')) return local({ review: choice('accept') });
        const result = await base.jev(input, signal);
        if (input.questions.review) reviews.push({
          generation: proposals.length,
          bytes: Buffer.byteLength(JSON.stringify(input)),
          proposal: input.state.proposal,
          verdict: readChoice(result?.answers, 'review', input.questions.review)?.choice ?? null,
        });
        return result;
      },
    };
    const assistant = createAgent({
      provider,
      onEvent(event) {
        if (event.type === 'tool.rejected') rejections.push({ generation: proposals.length, reason: event.reason });
      },
      models,
      rates: offline?.rates,
      tools: fixture(task, calls),
      limits: { maxSteps: 5, maxTokens: 12000 },
      instructions,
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
      proposals,
      rejections,
      reviews,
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
  const sum = key => cases.some(r => r[key] == null) ? null : cases.reduce((n, r) => n + r[key], 0);
  const cost = sum('cost');
  const rate = (key) => count(key) / cases.length;
  const latencies = cases.map((r) => r.ms).sort((a, b) => a - b);
  return {
    mode,
    n: cases.length,
    ...(compareReview && {
      reviewBytes: cases.flatMap(r => r.reviews).reduce((sum, review) => sum + review.bytes, 0),
    }),
    generations: cases.reduce((total, row) => total + row.models.length, 0),
    completion: rate('success'),
    answerMatch: 1 - rate('mismatch'),
    extraCalls: sum('extraCalls'),
    inputTokens: sum('inputTokens'),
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
      pricing: live ? 'USD (reported or estimated)' : 'synthetic',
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
