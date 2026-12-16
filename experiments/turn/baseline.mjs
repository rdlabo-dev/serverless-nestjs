import assert from 'node:assert/strict';
import { createAgent, tool } from '@agent-inside/core/ai-sdk';
import { ToolKind } from '@agent-inside/core';
import { z } from 'zod';
import { reviewQuestion } from '../../packages/core/dist/loop/repair.js';
import { replay, rates } from '../../eval/replay.mjs';
import { inventory } from './fixture.ts';
import cases from './cases.json' with { type: 'json' };

const inputSchema = z.strictObject({ sku: z.string() });

async function run(scenario, workers) {
  const { calls, counts, stock, reserve } = inventory();
  const approvals = [];
  const reviewed = [];
  const prompts = [];
  const rubrics = [];
  const offered = [];
  const provider = replay({
    next(input) {
      if (!workers) prompts.push(input.prompt.find(m => m.role === 'system').content);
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
      const call = proposal.calls?.[0];
      // The Workers terminal tools have their own criteria. The portable hosts return text.
      const review = input.questions.review;
      if (workers && call?.args.message !== undefined) {
        const kind = call.name === 'ask_user' ? 'question' : call.name === 'explain_blocker' ? 'limitation' : 'answer';
        assert.deepEqual(review, reviewQuestion(kind));
      }
      if (workers && call && !call.args.message) assert.deepEqual(review, reviewQuestion('operation', call.name === 'stock'));
      if (!workers) rubrics.push(JSON.stringify(review));
      reviewed.push(call?.args.message ?? (call ? call.name + ':' + call.args.sku : proposal.answer));
      return scenario.reviews[reviewed.length - 1][1];
    },
  }, workers);
  const tools = {
    stock: tool({ kind: ToolKind.Read, description: 'Count stock', inputSchema, execute: stock }),
    reserve: tool({
      kind: ToolKind.Action, description: 'Reserve', inputSchema,
      approve(args) {
        approvals.push({ name: 'reserve', args });
        return scenario.approved === true;
      },
      execute: reserve, reply: receipt => receipt,
    }),
  };
  const limits = { maxSteps: scenario.maxSteps ?? 5, maxParallelReads: 2, ...(scenario.maxTokens !== undefined && { maxTokens: scenario.maxTokens }) };
  const turn = await createAgent({ provider, tools, limits, rates }).run(scenario.question, { scope: ['owner'] });
  assert.deepEqual(reviewed, scenario.reviews.map(([name]) => name));
  assert.deepEqual(calls, scenario.calls);
  assert.deepEqual(counts, scenario.evidence.flat());
  assert.equal(offered.length, scenario.steps.length);
  assert.equal(turn.text, scenario.text);
  assert.equal(turn.finishReason, scenario.error === 'exhausted' ? 'max_steps' : scenario.error ?? 'completed');
  assert.equal(turn.errorCode, scenario.error);
  assert.equal(turn.usage.totalTokens, scenario.tokens[workers ? 'workers' : 'sdk']);

  // Model IDs belong to the adapter. Compare every selected tier, including repeated promotions.
  const models = turn.usage.calls.filter(c => c.stage === 'generate').map(c => c.model);
  assert.equal(models.length, offered.length);
  const tiers = new Map(Object.entries(provider.models).map(([tier, model]) => [model, tier]));
  const generations = models.map(model => {
    assert.ok(tiers.has(model), model);
    return tiers.get(model);
  });
  // Core renders the stopped tool as a completed reply. Compare the actual tool decision.
  const pending = turn.trace.some(t => t.stage === 'tool' && t.status === 'confirmation_required');
  assert.equal(pending, scenario.approved === false);
  const outcome = pending ? { stop: 'confirmation_required' }
    : turn.errorCode ? { stop: turn.finishReason } : { complete: turn.text };
  if (!workers) {
    // Replay raw counts and reported prices. Never feed the estimate back into Rust.
    charges.push(turn.usage.calls.map(c => ({
      tokens: c.tokens,
      charge: {
        cost: c.costStatus === 'reported' ? c.cost : undefined,
        inputTokens: c.inputTokens, outputTokens: c.outputTokens,
        cachedInputTokens: c.cachedInputTokens, rate: rates[c.model],
      },
    })));
  }
  return { approvals, calls, reviewed, offered, generations, outcome, prompts, rubrics, cost: turn.usage.cost };
}

export const reference = [];
export const charges = [];
for (const scenario of cases) {
  const { prompts, rubrics, cost, ...sdk } = await run(scenario, false);
  assert.deepEqual(await run(scenario, true), { ...sdk, prompts: [], rubrics: [], cost: null }, scenario.question);
  reference.push({ ...sdk, prompts, rubrics, cost });
}
