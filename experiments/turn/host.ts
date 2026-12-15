// Compiled for Node and workerd. Tool implementations belong to the host.
import { Turn } from './dist/turn_probe.js';
export { initSync } from './dist/turn_probe.js';
import type cases from './cases.json';

function inventory(calls: string[]) {
  return {
    async stock({ sku }: { sku: string }) {
      calls.push('stock:' + sku);
      return sku === 'red' ? 12 : 4;
    },
    async reserve({ sku }: { sku: string }) {
      calls.push('reserve:' + sku);
      return { sku };
    },
  };
}

export async function replay(scenario: typeof cases[number]) {
  const turn = new Turn(scenario.maxSteps ?? 5, ['stock'], ['reserve']);
  const calls: string[] = [];
  const tools = inventory(calls);
  const reviewed: string[] = [];
  const generations: boolean[] = [];
  const evidence = [];
  let response: unknown = null;
  try {
    for (;;) {
      const request = JSON.parse(turn.step(JSON.stringify(response)));
      if ('generate' in request) {
        generations.push(request.generate.promoted);
        if (request.generate.evidence) evidence.push(request.generate.evidence);
        response = scenario.steps[generations.length - 1];
      } else if ('review' in request) {
        const p = request.review;
        reviewed.push(p.text ?? p.name + ':' + p.args.sku);
        response = scenario.reviews[reviewed.length - 1][1];
      } else if ('execute' in request) {
        response = await Promise.all(request.execute.map(async ({ name, args }: {
          name: keyof typeof tools; args: { sku: string };
        }) => {
          const result = await tools[name](args);
          return typeof result === 'number' ? result : 'Reserved ' + result.sku + '.';
        }));
      } else {
        return { calls, reviewed, generations, evidence, outcome: request };
      }
    }
  } finally {
    turn.free();
  }
}
