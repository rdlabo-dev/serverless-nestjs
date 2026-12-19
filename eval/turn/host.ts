// Compiled for Node and workerd. Tool implementations belong to the host.
import { Turn } from './dist/turn_probe.js';
export { initSync, Turn } from './dist/turn_probe.js';
import type cases from './cases.json';

import { inventory } from './fixture.ts';

const parameters = {
  type: 'object',
  properties: { sku: { type: 'string' } },
  required: ['sku'],
  additionalProperties: false,
};
export const stockTool = { name: 'stock', kind: 'read', parameters };
export const catalog = JSON.stringify([stockTool, { name: 'reserve', kind: 'action', parameters }]);

type Scenario = (typeof cases)[number] & { charges: { tokens: number; charge: object }[] };

export function replay(scenario: Scenario) {
  return drive(scenario, undefined, true);
}

export async function drive(
  scenario: Scenario,
  capture?: (receipt: string, reply: string) => void,
  replayAnswerReview = false,
) {
  const turn = Turn.configured(
    JSON.stringify({ replayAnswerReview, maxSteps: scenario.maxSteps, maxParallelReads: 2 }),
    catalog,
  );
  let maxParallelReads: number | undefined = 2;
  const { calls, stock, reserve } = inventory();
  const tools = { stock, reserve };
  const approvals = [];
  const prompts: string[] = [];
  const rubrics: string[] = [];
  const reviewed: string[] = [];
  const generations: string[] = [];
  const evidence = [];
  const offered: string[][] = [];
  const charges = scenario.charges.values();
  let usage = charges.next().value;
  let maxTokens = scenario.maxTokens;
  let response: unknown = null;
  try {
    for (;;) {
      const receipt = JSON.stringify({ value: response, ...usage, maxTokens, maxParallelReads });
      const reply = turn.step(receipt);
      capture?.(receipt, reply);
      const request = JSON.parse(reply);
      maxTokens = undefined;
      maxParallelReads = undefined;
      usage = undefined;
      if ('generate' in request) {
        usage = charges.next().value;
        prompts.push(request.generate.system);
        offered.push(request.generate.tools);
        generations.push(request.generate.tier);
        if (request.generate.evidence) evidence.push(request.generate.evidence);
        response = scenario.steps[generations.length - 1];
      } else if ('review' in request) {
        usage = charges.next().value;
        rubrics.push(request.rubric);
        const p = request.review;
        reviewed.push(p.text ?? p.name + ':' + p.args.sku);
        response = scenario.reviews[reviewed.length - 1][1];
      } else if ('approve' in request) {
        approvals.push(request.approve);
        response = scenario.approved === true;
      } else if ('execute' in request) {
        response = await Promise.all(
          request.execute.map((call: { name: keyof typeof tools; args: { sku: string } }) =>
            tools[call.name](call.args),
          ),
        );
      } else {
        const {
          usage: { totalTokens, cost },
          errorCode,
          ...outcome
        } = request;
        if (outcome.stop === 'max_steps' && errorCode !== 'exhausted') throw Error('Unexpected step error');
        return {
          approvals,
          calls,
          reviewed,
          prompts,
          rubrics,
          offered,
          generations,
          evidence,
          totalTokens,
          cost,
          outcome,
          finishReason: outcome.stop ?? 'completed',
          text: outcome.complete ?? null,
        };
      }
    }
  } finally {
    turn.free();
  }
}
