import { reviewedModel } from '../reviewed-model.mjs';
import assert from 'node:assert/strict';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { tool, ToolKind } from '@agent-inside/core';
import { z } from 'zod';
import { repairs, reviewQuestion } from '../../sdk/typescript/core/dist/loop/repair.js';
import { replay, rates } from '../../eval/replay.mjs';
import { inventory } from './fixture.ts';
import cases from './cases.json' with { type: 'json' };

const inputSchema = z.strictObject({ sku: z.string() });

// Join SDK tool results to their actual arguments, excluding rejected calls.
function sdkEvidence(messages) {
  const inputs = new Map();
  const rows = [];
  for (const { role, content } of messages) {
    if (role !== 'assistant' && role !== 'tool') continue;
    for (const part of content) {
      if (part.type === 'tool-call') inputs.set(part.toolCallId, part);
      if (part.type !== 'tool-result' || part.output.type === 'error-text') continue;
      const call = inputs.get(part.toolCallId);
      assert.equal(call?.toolName, part.toolName);
      assert.equal(part.output.type, 'json');
      rows.push({ name: part.toolName, args: structuredClone(call.input), result: part.output.value });
    }
  }
  return rows;
}

function workersEvidence(messages) {
  return messages.flatMap(({ role, content }) =>
    role === 'user' && content.startsWith('{') ? (JSON.parse(content).evidence ?? []) : [],
  );
}

async function run(scenario, workers, direct) {
  const { calls, counts, stock, reserve } = inventory();
  const generationEvidence = [],
    reviewEvidence = [];
  const results = scenario.evidence.flat();
  const expectedReads = scenario.calls
    .filter(name => name.startsWith('stock:'))
    .map((call, i) => ({
      name: 'stock',
      args: { sku: call.slice('stock:'.length) },
      result: results[i],
    }));
  // Use the dispatch count only for timing. Names, arguments and results come from the fixture.
  const expectedGeneration = [],
    expectedReview = [];
  function checkEvidence() {
    assert.deepEqual(generationEvidence, expectedGeneration, scenario.question + ' generation evidence');
    assert.deepEqual(reviewEvidence, expectedReview, scenario.question + ' review evidence');
  }
  const approvals = [];
  const reviewed = [];
  const prompts = [];
  const rubrics = [];
  const offered = [];
  const provider = replay(
    {
      next(input) {
        expectedGeneration.push(expectedReads.slice(0, calls.length));
        generationEvidence.push(workers ? workersEvidence(input.input) : sdkEvidence(input.prompt));
        if (!workers) {
          // SDK feedback travels on the declined tool result. Text-only hosts
          // receive the same guidance in their system message.
          const system = input.prompt.find(m => m.role === 'system').content;
          const last = input.prompt.at(-1);
          const feedback =
            last.role === 'tool'
              ? last.content.find(
                  part => part.output?.type === 'error-text' && part.output.value === repairs.unexecutedRead,
                )?.output.value
              : undefined;
          prompts.push([system, feedback].filter(Boolean).join(' '));
        }
        // Workers also advertises built-in reply tools.
        offered.push((input.tools ?? []).map(t => t.name).filter(name => Object.hasOwn(tools, name)));
        const step = scenario.steps[offered.length - 1];
        // Direct Workers asks for a dedicated terminal tool when no business call remains.
        if (workers && step.text && offered.at(-1).length === 0) {
          assert.equal(input.tools.length, 1);
          const name = input.tools[0].name;
          assert.equal(name, scenario.reviews[reviewed.length - 1][1] === 'clarify' ? 'ask_user' : 'explain_blocker');
          return { name, args: { message: step.text } };
        }
        return structuredClone(step);
      },
      review(proposal, input) {
        expectedReview.push(expectedReads.slice(0, calls.length));
        reviewEvidence.push((workers ? workersEvidence : sdkEvidence)(input.state.observations ?? []));
        const call = proposal.calls?.[0];
        // The Workers terminal tools have their own criteria. The portable hosts return text.
        const review = input.questions.review;
        if (!workers) rubrics.push(JSON.stringify(review));
        else if (call) {
          const kind = { ask_user: 'question', explain_blocker: 'limitation', answer_question: 'answer' };
          assert.deepEqual(review, reviewQuestion(kind[call.name] ?? 'operation', call.name === 'stock'));
        }
        reviewed.push(call?.args.message ?? (call ? call.name + ':' + call.args.sku : proposal.answer));
        return scenario.reviews[reviewed.length - 1][1];
      },
    },
    workers,
  );
  const read = tool({ kind: ToolKind.Read, description: 'Count stock', inputSchema, execute: stock });
  const tools = {
    stock: read,
    reserve: tool({
      kind: ToolKind.Action,
      description: 'Reserve',
      inputSchema,
      approval: direct
        ? 'required'
        : function (args) {
            approvals.push({ name: 'reserve', args });
            return scenario.approved === true ? 'not_required' : 'required';
          },
      preview: ({ sku }) => ({
        revision: '1',
        summary: 'Reserve ' + sku,
        changes: { [sku]: { after: 1 } },
      }),
      execute: reserve,
      reply: receipt => receipt,
    }),
  };
  const limits = { maxSteps: scenario.maxSteps, maxParallelReads: 2 };
  if (scenario.maxTokens !== undefined) limits.maxTokens = scenario.maxTokens;
  const tiers = new Map(Object.entries(provider.models).map(([tier, model]) => [model, tier]));
  if (direct) {
    const generations = [];
    const observed = Object.assign(
      models => {
        const client = provider(models);
        return {
          ...client,
          transport(query, selected) {
            assert.ok(tiers.has(query.model), query.model);
            generations.push(tiers.get(query.model));
            return client.transport(query, selected);
          },
        };
      },
      { models: provider.models },
    );
    const { text, errorCode, finishReason, usage } = await direct({
      async routing(signal) {
        const { answers, ...usage } = await provider(provider.models).jev(
          {
            state: { question: scenario.question },
            questions: { difficulty: {} },
          },
          signal,
        );
        return { value: { classification: answers.difficulty }, ...usage };
      },
      journal: {
        operation: 'inventory',
        saved: null,
        version: '1',
        authorize: () => true,
        approve(record) {
          approvals.push(record.call);
          return scenario.approved === true && { approved: record, authorized: true, valid: true, revision: '1' };
        },
        claim: claimed => ({ claimed, authorized: true, valid: true, revision: '1' }),
      },
      provider: observed,
      tools,
      limits,
      question: scenario.question,
      signal: new AbortController().signal,
    });
    checkEvidence();
    return {
      approvals,
      calls,
      reviewed,
      offered,
      generations,
      counts,
      generationEvidence,
      reviewEvidence,
      outcome: errorCode ? { stop: finishReason } : { complete: text },
      totalTokens: usage.totalTokens,
      cost: usage.cost,
      finishReason,
      text: text ?? null,
    };
  }
  const turn = await createAgent({
    model: reviewedModel(Object.assign(workers ? provider : aiSdk(provider), { rates: rates })),
    tools,
  }).run(scenario.question, { scope: ['owner'], limits });
  checkEvidence();
  assert.deepEqual(
    reviewed,
    scenario.reviews.map(([name]) => name),
  );
  assert.deepEqual(calls, scenario.calls);
  assert.deepEqual(counts, scenario.evidence.flat());
  assert.equal(offered.length, scenario.steps.length);
  assert.equal(turn.text, scenario.text);
  assert.equal(turn.finishReason, scenario.error === 'exhausted' ? 'max_steps' : (scenario.error ?? 'completed'));
  assert.equal(turn.errorCode, scenario.error);
  assert.equal(turn.usage.totalTokens, scenario.tokens[workers ? 'workers' : 'sdk']);

  // Model IDs belong to the adapter. Compare every selected tier, including repeated promotions.
  const models = turn.usage.calls.filter(c => c.stage === 'generate').map(c => c.model);
  assert.equal(models.length, offered.length);
  const generations = models.map(model => {
    assert.ok(tiers.has(model), model);
    return tiers.get(model);
  });
  // Core renders the stopped tool as a completed reply. Compare the actual tool decision.
  const pending = turn.trace.some(t => t.stage === 'tool' && t.status === 'confirmation_required');
  assert.equal(pending, scenario.approved === false);
  const outcome = pending
    ? { stop: 'confirmation_required' }
    : turn.errorCode
      ? { stop: turn.finishReason }
      : { complete: turn.text };
  const trace = { approvals, calls, reviewed, offered, generations, outcome };
  const observed = {
    ...trace,
    generationEvidence,
    reviewEvidence,
    totalTokens: turn.usage.totalTokens,
    cost: turn.usage.cost,
    finishReason: turn.finishReason,
    text: turn.text,
  };
  if (workers) {
    assert.equal(turn.usage.cost, null);
    return { trace, observed };
  }
  // Give Rust the original counts and reported prices. Withhold estimates.
  const charges = turn.usage.calls.map(
    ({ tokens, inputTokens, outputTokens, cachedInputTokens, model, costStatus, cost }) => ({
      tokens,
      charge: {
        inputTokens,
        outputTokens,
        cachedInputTokens,
        rate: rates[model],
        cost: costStatus === 'reported' ? cost : undefined,
      },
    }),
  );
  return { trace, charges, observed, expected: { ...trace, prompts, rubrics, cost: turn.usage.cost } };
}

// Keep baseline.mjs usable without building Wasm.
export function runDirect(scenario, direct) {
  return run(scenario, true, direct);
}

export const reference = [];
for (const scenario of cases) {
  const { trace, charges, expected, observed: sdk } = await run(scenario, false);
  const workers = await run(scenario, true);
  assert.deepEqual(workers.trace, trace, scenario.question);
  reference.push({ scenario: { ...scenario, charges }, expected, sdk, workers: workers.observed });
}
