import { readChoice } from '../sdk/typescript/core/dist/routing/jev.js';
import { modelHistory } from '@agent-inside/core/structured';
import { createAgent } from '@agent-inside/core';
import { aiSdk, aiSdkUsage } from '@agent-inside/core/ai-sdk';
import { openRouter } from '@agent-inside/core/openrouter';
import { generateText, stepCountIs, tool, wrapLanguageModel } from 'ai';
import { experiments, scenarios, seed, handoff } from './experiments.mjs';
import { impact } from './impact.mjs';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { tasks, fixture, grade, instructions } from './cases.mjs';

const {
  values: {
    live,
    'compare-review': compareReview,
    'compare-sdk': sdkOnly,
    'compare-harness': quick,
    suite,
    repeat = '1',
    'max-calls': maxCalls,
  },
} = parseArgs({
  options: {
    suite: { type: 'string' },
    repeat: { type: 'string' },
    'max-calls': { type: 'string' },
    'compare-harness': { type: 'boolean' },
    'compare-sdk': { type: 'boolean' },
    live: { type: 'boolean' },
    'compare-review': { type: 'boolean' },
  },
});
const harness = quick || suite !== undefined;
const trials = Number(repeat);
if (!Number.isSafeInteger(trials) || trials < 1 || trials > 100 || (!harness && trials !== 1))
  throw Error('Expected 1–100 harness trials');
if (quick && suite !== undefined) throw Error('Choose quick comparison or one suite');
const samples = suite === undefined ? tasks : scenarios(suite);
if (maxCalls !== undefined && (!Number.isSafeInteger(+maxCalls) || +maxCalls < 1)) throw Error('Invalid --max-calls');
if (live && harness && !maxCalls) throw Error('Supply --max-calls for live harness comparisons');
let attempts = 0,
  capped = false;
function charge() {
  if (maxCalls !== undefined && attempts >= Number(maxCalls)) {
    capped = true;
    throw Error('Model call limit reached');
  }
  attempts++;
}
const compareSdk = sdkOnly || harness;
if ([compareReview, sdkOnly, harness].filter(Boolean).length > 1) throw Error('Choose one comparison per run');
if (live && !process.env.OPENROUTER_API_KEY) throw Error('Set OPENROUTER_API_KEY for the opt-in paid evaluation');
const comparing = compareReview || compareSdk;
const limits = { maxSteps: 5, maxTokens: 12000 };
const tiers = ['routine', 'reasoning', 'advanced'];
const offline = live ? undefined : await import('./replay.mjs');
const connection = live
  ? openRouter(process.env.OPENROUTER_API_KEY, compareSdk ? { pricing: false } : undefined)
  : undefined;
const ids =
  offline?.ids ??
  Object.fromEntries(tiers.map(t => [t, process.env['MODEL_' + t.toUpperCase()] || connection.models[t]]));
function choice(choice) {
  return { type: 'choice', choice, confidence: 1 };
}
const modes = harness
  ? ['sdk', ...(suite ? experiments[suite] : ['agent']), 'agent-reviewed']
  : compareSdk
    ? ['sdk', 'agent-reviewed']
    : compareReview
      ? ['fixed', 'fixed-reviewed', 'auto', 'auto-reviewed']
      : ['routine', 'advanced', 'auto'];
// Only the synthetic read-only fixtures use these zero-cost decisions.
function local(answers) {
  return { answers, tokens: 0, inputTokens: 0, outputTokens: 0, cost: 0 };
}
// Same read handlers, prompt, model, step limit and deadline as the fixed agent.
async function runSdk(model, tools, prompt, abortSignal) {
  const { steps, text } = await generateText({
    model,
    tools,
    system: instructions,
    ...(Array.isArray(prompt) ? { messages: prompt } : { prompt }),
    abortSignal,
    maxRetries: 0,
    stopWhen: [
      stepCountIs(limits.maxSteps),
      ({ steps }) => steps.reduce((n, s) => n + (s.usage.totalTokens ?? 0), 0) >= limits.maxTokens,
    ],
  });
  const calls = steps.map(step => ({
    stage: 'generate',
    ...aiSdkUsage(model, { ...step, totalUsage: step.usage }),
  }));
  const sum = key => (calls.some(c => c[key] == null) ? null : calls.reduce((n, c) => n + c[key], 0));
  const unknown = calls.some(c => c.usageStatus === 'unknown');
  return {
    text,
    usage: {
      calls,
      inputTokens: sum('inputTokens'),
      totalTokens: unknown ? null : sum('tokens'),
      cost: sum('cost'),
    },
  };
}

const history = modelHistory();
const rows = [];
for (const [index, task] of samples.entries()) {
  const resume = task.history ? await seed(task) : null;
  for (let trial = 0; trial < trials; trial++) {
    for (let i = 0; i < modes.length; i++) {
      const mode = modes[(i + index + trial) % modes.length];
      rows.push(await measure(task, mode, trial, resume));
    }
  }
}

async function measure(task, mode, trial, resume) {
  const native = mode === 'sdk' || mode === 'sdk-repeat';
  const calls = [];
  const seen = { classify: 0, tool: 0, answer: 0, compact: 0, handoffReview: 0, summaries: 0, forced: 0 };
  const stop = new AbortController();
  let stopped = false;
  const base = connection ?? offline.replay(offline.script(task, calls));
  const auto = mode.startsWith('auto');
  const fixed = comparing ? 'reasoning' : mode;
  const models = auto ? ids : Object.fromEntries(tiers.map(t => [t, ids[fixed]]));
  const start = attempts;
  const reviews = [];
  const proposals = [];
  const rejections = [];
  const provider = {
    ...base,
    model: id =>
      wrapLanguageModel({
        model: base.model(id),
        middleware: {
          specificationVersion: 'v3',
          async wrapGenerate({ doGenerate, params }) {
            if (
              task.history &&
              params.prompt.some(m => m.role === 'system' && m.content.includes('Update a handoff'))
            ) {
              if (mode === 'verbatim') return handoff('');
              charge();
              seen.compact++;
              return offline ? handoff(task.history[0][0]) : doGenerate();
            }
            charge();
            // Keep a slot for failed attempts so later events retain their generation number.
            const index = proposals.push(null) - 1;
            const result = await doGenerate();
            proposals[index] = result.content
              .filter(c => c.type === 'tool-call')
              .map(c => ({ name: c.toolName, input: c.input }));
            return result;
          },
        },
      }),
    async jev(input, signal) {
      const proposal = input.state?.proposal;
      const stage = input.questions.difficulty
        ? 'classify'
        : proposal?.calls
          ? 'tool'
          : proposal
            ? 'answer'
            : 'handoffReview';
      if (stage === 'classify' && ((compareReview && !auto) || mode === 'no-classification'))
        return local({ difficulty: choice('reasoning') });
      if (input.questions.review) {
        if (
          (compareReview && !mode.endsWith('-reviewed')) ||
          mode === 'agent' ||
          (stage === 'tool' && mode === 'answer-only') ||
          (stage === 'answer' && mode === 'tool-only')
        )
          return local({ review: choice('accept') });
        if (stage === 'tool' && suite === 'recovery' && !seen.forced) {
          seen.forced++;
          if (mode === 'stop-on-rejection') {
            stopped = true;
            stop.abort();
          }
          return local({ review: choice('lookup') });
        }
        if (input.state.tools) {
          if (mode === 'no-summary') {
            input = structuredClone(input);
            delete input.state.tools;
          } else seen.summaries++;
        }
      }
      charge();
      seen[stage]++;

      const result = await base.jev(input, signal);
      if (input.questions.review)
        reviews.push({
          generation: proposals.length,
          bytes: Buffer.byteLength(JSON.stringify(input)),
          proposal: input.state.proposal,
          verdict: readChoice(result?.answers, 'review', input.questions.review)?.choice ?? null,
        });
      return result;
    },
  };
  const tools = fixture(task, calls, native ? tool : undefined);
  const assistant = native
    ? null
    : createAgent({ model: Object.assign(aiSdk(provider, models), { rates: offline?.rates }), tools });
  const before = performance.now();
  let reply, usage, error;
  try {
    const prompt = task.context + '\n' + task.question;
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(60000)]);
    const turn = assistant
      ? await (resume ? resume(assistant) : assistant).run(prompt, {
          signal,
          onEvent(event) {
            if (event.type === 'tool.rejected') rejections.push({ generation: proposals.length, reason: event.reason });
          },
          limits,
          instructions,
        })
      : await runSdk(
          provider.model(ids.reasoning),
          tools,
          task.history
            ? [
                ...task.history.flatMap(([user, answer]) => [
                  { role: 'user', content: user },
                  { role: 'assistant', content: answer },
                ]),
                { role: 'user', content: prompt },
              ]
            : prompt,
          signal,
        );
    ({ text: reply, usage } = turn);
    if (turn.errorCode) error = turn.errorCode;
  } catch (e) {
    error = e.name;
    usage = e.usage;
  }
  if (capped) throw Error('Model call limit reached. Discarding incomplete comparisons.');
  if (stopped && calls.length) throw Error('Stopped probe executed a read');
  if (stopped && ['AbortError', 'unavailable', 'exhausted', 'cancelled'].includes(error)) error = undefined;
  if (!comparing && usage && !auto) history.record(usage);
  const modelsUsed = usage?.calls.filter(s => s.stage === 'generate').map(s => s.model) ?? [];
  const judged = grade(task, reply, calls);
  return {
    id: trials > 1 ? task.id + '#' + (trial + 1) : task.id,
    ...(harness && { question: task.question, trial: trial + 1, caseId: task.id, seen, stopped, usage: usage?.calls }),
    mode,
    ...judged,
    modelCalls: attempts - start,
    proposals,
    rejections,
    reviews,
    success: !stopped && !error && judged.success,
    models: modelsUsed,
    escalated: new Set(modelsUsed).size > 1,
    cost: compareSdk && !live ? null : (usage?.cost ?? null),
    inputTokens: usage?.inputTokens ?? null,
    tokens: usage?.totalTokens ?? null,
    ms: Math.round(performance.now() - before),
    error,
    calls,
    reply,
  };
}
const summary = modes.map(mode => {
  const cases = rows.filter(r => r.mode === mode);
  const count = key => cases.filter(r => r[key]).length;
  const sum = key => (cases.some(r => r[key] == null) ? null : cases.reduce((n, r) => n + r[key], 0));
  const cost = sum('cost');
  const tokens = sum('tokens');
  const successes = count('success');
  const rate = key => count(key) / cases.length;
  const latencies = cases.map(r => r.ms).sort((a, b) => a - b);
  const percentile = p => latencies[Math.ceil(latencies.length * p) - 1];
  return {
    mode,
    n: cases.length,
    ...(compareReview && {
      reviewBytes: cases.flatMap(r => r.reviews).reduce((sum, review) => sum + review.bytes, 0),
    }),
    modelCalls: sum('modelCalls'),
    tokens,
    ...(harness && {
      seen: Object.fromEntries(
        Object.keys(cases[0].seen).map(key => [key, cases.reduce((n, r) => n + r.seen[key], 0)]),
      ),
      allTrialsPassed:
        samples.filter(t => cases.filter(r => r.caseId === t.id).every(r => r.success)).length / samples.length,
      tokensPerSuccess: tokens !== null && successes ? tokens / successes : null,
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
    costPerSuccess: cost !== null && successes ? cost / successes : null,
    p50ms: percentile(0.5),
    p95ms: percentile(0.95),
  };
});
if (!live) {
  if (summary.some(row => !Number.isSafeInteger(row.inputTokens))) throw new Error('Missing replay input counts');
  for (const row of rows) {
    const expected = row.mode.startsWith('auto')
      ? row.calls.length > 1
        ? 'reasoning'
        : 'routine'
      : comparing
        ? 'reasoning'
        : row.mode;
    if (!suite && comparing && row.mode.endsWith('-reviewed') !== !!row.reviews.length)
      throw new Error('Unexpected review path for ' + row.id + ' in ' + row.mode);
    if (!row.models.length || row.models.some(model => model !== ids[expected]))
      throw new Error('Unexpected replay route for ' + row.id + ' in ' + row.mode);
  }
}
console.log(
  JSON.stringify(
    {
      source: live ? 'openrouter' : 'scripted-replay',
      pricing: compareSdk
        ? live
          ? 'USD (reported only)'
          : 'unpriced'
        : live
          ? 'USD (reported or estimated)'
          : 'synthetic',
      ids,
      ...(!comparing && { calibration: history.snapshot() }),
      summary,
      ...(harness && {
        suite: suite ?? 'quick',
        trials,
        attempts,
        limits,
        commit: process.env.GITHUB_SHA,
        sdk: JSON.parse(readFileSync(new URL('../node_modules/ai/package.json', import.meta.url))).version,
        fixtures: createHash('sha256')
          .update(JSON.stringify([samples, instructions]))
          .digest('hex'),
        impact: impact(rows, summary),
      }),
      rows,
    },
    null,
    2,
  ),
);
if (rows.some(r => r.error || (!live && !r.success && !r.stopped))) process.exitCode = 1;
