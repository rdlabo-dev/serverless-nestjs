import { modelHistory } from '@agent-inside/core/experimental/agent';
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
const modes = ['routine', 'advanced', 'auto', 'auto-history'];
const history = modelHistory();
const rows = [];
for (const [index, task] of tasks.entries()) {
  // Keep both auto arms independent of this question and of each other.
  const prior = history.snapshot();
  const calibration = [];
  for (let i = 0; i < modes.length; i++) {
    const mode = modes[(i + index) % modes.length];
    const calls = [];
    const provider = connection ?? replay(task, calls);
    const models = mode.startsWith('auto') ? ids : Object.fromEntries(tiers.map((t) => [t, ids[mode]]));
    const assistant = createAgent({
      provider,
      models,
      rates,
      modelHistory: modelHistory(mode === 'auto-history' ? prior : {}),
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
    if (usage && !mode.startsWith('auto')) calibration.push(usage);
    const modelsUsed = usage?.calls.filter((s) => s.stage === 'generate').map((s) => s.model) ?? [];
    const judged = grade(task, reply, calls);
    rows.push({
      id: task.id,
      mode,
      ...judged,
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
  for (const usage of calibration) history.record(usage);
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
    completion: rate('success'),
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
  const selected = (mode) => rows.filter((row) => row.mode === mode).map((row) => row.models[0]);
  const cold = selected('auto');
  const warm = selected('auto-history');
  if (warm[0] !== cold[0] || !warm.some((model, i) => model === ids.advanced && cold[i] === ids.routine))
    throw new Error('Replay must demonstrate a history-driven change after calibration');
}
console.log(
  JSON.stringify(
    {
      source: live ? 'openrouter' : 'scripted-replay',
      pricing: live ? 'reported USD' : 'synthetic',
      ids,
      calibration: history.snapshot(),
      summary,
      rows,
    },
    null,
    2,
  ),
);
if (rows.some((r) => r.error || (!live && !r.success))) process.exitCode = 1;
