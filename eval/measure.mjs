import { reviewedModel } from './reviewed-model.mjs';
import { readChoice } from '../sdk/typescript/core/dist/routing/jev.js';
import { createAgent } from '@agent-inside/core';
import { aiSdk, aiSdkUsage } from '@agent-inside/core/ai-sdk';
import { generateText, stepCountIs, tool, wrapLanguageModel } from 'ai';
import { handoff } from './experiments.mjs';
import { fixture, grade, instructions, validProposal } from './cases.mjs';
import * as replay from './replay.mjs';

export const quickModes = ['sdk', 'agent', 'agent-reviewed'];
export const limits = { maxSteps: 5, maxTokens: 12000 };

// Only the synthetic read-only fixtures use these zero-cost decisions.
function local(key, choice) {
  const answers = { [key]: { type: 'choice', choice, confidence: 1 } };
  return { answers, tokens: 0, inputTokens: 0, outputTokens: 0, cost: 0 };
}
// Same read handlers, prompt, model, step limit and deadline as the fixed agent.
async function runSdk(model, tools, prompt, abortSignal, system) {
  const { steps, text } = await generateText({
    model,
    tools,
    system,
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
    finishReason: steps.length === limits.maxSteps && steps.at(-1).toolCalls.length ? 'max_steps' : undefined,
    usage: {
      calls,
      inputTokens: sum('inputTokens'),
      totalTokens: unknown ? null : sum('tokens'),
      cost: sum('cost'),
    },
  };
}

// Default to scripted replay. Only the CLI supplies a live connection and shared call ceiling.
export async function measure(
  task,
  mode,
  { connection, ids = replay.ids, history, chargeAttempt, suite = 'quick', trial, resume } = {},
) {
  const comparing = suite !== 'routing';
  const compareReview = suite === 'review';
  const harness = comparing && !compareReview && suite !== 'sdk';
  const offline = connection ? undefined : replay;
  let modelCalls = 0;
  function charge() {
    chargeAttempt?.();
    modelCalls++;
  }
  const native = mode === 'sdk' || mode === 'sdk-repeat';
  const calls = [];
  const seen = { classify: 0, tool: 0, answer: 0, compact: 0, handoffReview: 0, summaries: 0, forced: 0 };
  const stop = new AbortController();
  let stopped = false;
  let activeStage;
  const base = connection ?? offline.replay(offline.script(task, calls));
  const auto = mode.startsWith('auto');
  const fixed = comparing ? 'reasoning' : mode;
  const models = auto ? ids : Object.fromEntries(Object.keys(ids).map(t => [t, ids[fixed]]));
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
          async wrapGenerate({ doGenerate }) {
            if (activeStage === 'compact') {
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
        return local('difficulty', 'reasoning');
      if (input.questions.review) {
        if (
          (compareReview && !mode.endsWith('-reviewed')) ||
          mode === 'agent' ||
          (stage === 'tool' && mode === 'answer-only')
        )
          return local('review', 'accept');
        if (stage === 'tool' && suite === 'recovery' && !seen.forced) {
          seen.forced++;
          if (mode === 'stop-on-rejection') {
            stopped = true;
            stop.abort();
          }
          return local('review', 'lookup');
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
          proposal,
          valid: validProposal(task, proposal, calls),
          verdict: readChoice(result?.answers, 'review', input.questions.review)?.choice ?? null,
        });
      return result;
    },
  };
  const tools = fixture(task, calls, native ? tool : undefined);
  const model = native ? null : Object.assign(aiSdk(provider, models), { rates: offline?.rates });
  const assistant = native
    ? null
    : createAgent({ model: mode === 'agent' || mode === 'tool-only' ? model : reviewedModel(model), tools });
  const before = performance.now();
  let reply, usage, error, finishReason;
  try {
    const prompt = task.context + '\n' + task.question;
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(60000)]);
    const turn = assistant
      ? await (resume ? resume(assistant) : assistant).run(prompt, {
          signal,
          onEvent(event) {
            if (event.type === 'stage.started') activeStage = event.stage;
            if (event.type === 'tool.rejected') rejections.push({ generation: proposals.length, reason: event.reason });
          },
          limits,
          instructions: task.instructions ?? instructions,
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
          task.instructions ?? instructions,
        );
    ({ text: reply, usage, finishReason } = turn);
    if (turn.errorCode) error = turn.errorCode;
  } catch (e) {
    error = e.name;
    usage = e.usage;
  }
  if (stopped && calls.length) throw Error('Stopped probe executed a read');
  if (stopped && ['AbortError', 'unavailable', 'exhausted', 'cancelled'].includes(error)) error = undefined;
  if (!comparing && usage && !auto) history.record(usage);
  const modelsUsed = usage?.calls.filter(s => s.stage === 'generate').map(s => s.model) ?? [];
  const judged = grade(task, reply, calls);
  return {
    id: trial !== undefined ? task.id + '#' + (trial + 1) : task.id,
    ...(harness && {
      question: task.question,
      trial: (trial ?? 0) + 1,
      caseId: task.id,
      seen,
      stopped,
      usage: usage?.calls,
    }),
    mode,
    ...judged,
    stepLimit: finishReason === 'max_steps',
    modelCalls,
    proposals,
    rejections,
    reviews,
    success: !stopped && !error && judged.success,
    models: modelsUsed,
    escalated: new Set(modelsUsed).size > 1,
    cost: comparing && !compareReview && offline ? null : (usage?.cost ?? null),
    inputTokens: usage?.inputTokens ?? null,
    tokens: usage?.totalTokens ?? null,
    ms: Math.round(performance.now() - before),
    error,
    calls,
    reply,
  };
}
