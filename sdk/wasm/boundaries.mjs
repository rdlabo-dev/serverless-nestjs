import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const parameters = {
  type: 'object',
  properties: { sku: { type: ['string', 'null'] } },
  required: ['sku'],
  additionalProperties: false,
};

function lookup(sku) {
  return { calls: [{ name: 'stock', args: { sku } }] };
}

export async function checkJson(Agent) {
  assert.throws(() => new Agent({ tools: { stock: { parameters: { limit: NaN }, execute() {} } } }), /JSON/);
  const reads = [];
  const visible = [];
  function run(sku, result) {
    return new Agent({
      tools: {
        stock: {
          parameters,
          execute(args) {
            reads.push(args.sku);
            return result;
          },
        },
      },
      model({ review, evidence }) {
        if (review) return 'accept';
        if (!evidence.length) return lookup(sku);
        visible.push(evidence[0].result);
        return { text: 'done' };
      },
    }).run('Stock?');
  }

  for (const value of [NaN, Infinity, -Infinity, undefined, new Date()]) {
    await assert.rejects(run(value, 1), /JSON/);
  }
  assert.deepEqual(reads, []);
  const cyclic = {};
  cyclic.self = cyclic;
  for (const value of [
    NaN,
    new Map(),
    { count: Infinity },
    [undefined],
    Array(1),
    { [Symbol()]: 12 },
    1n,
    cyclic,
    { toJSON: () => 42 },
  ]) {
    await assert.rejects(run('red', value), /JSON/);
  }
  assert.deepEqual(visible, []);
  const shared = { count: 0 };
  await run(null, [null, shared, shared]);
  assert.equal(reads.at(-1), null);
  assert.deepEqual(visible, [[null, shared, shared]]);
}

export async function checkCorrections(Agent) {
  const fixtures = new URL('../../test/fixtures/tool-contract/argument-correction.v1.json', import.meta.url);
  const counts = { red: 12, white: 4 };
  for (const { question, initialSku } of JSON.parse(await readFile(fixtures, 'utf8'))) {
    const reads = [];
    const agent = new Agent({
      tools: {
        stock: {
          parameters,
          execute({ sku }) {
            reads.push(sku);
            return counts[sku];
          },
        },
      },
      model({ question, generate, review, evidence }) {
        if (review) {
          assert.equal(generate, undefined);
          return review.args && review.args.sku !== question ? 'arguments' : 'accept';
        }
        if (evidence.length) {
          assert.equal(generate.rejectedArguments, null);
          return { text: String(evidence[0].result) };
        }
        if (!generate.rejectedArguments) return lookup(initialSku);
        assert.equal(generate.required, 'stock');
        assert.equal(generate.rejectedArguments.sku, initialSku);
        assert.notEqual(generate.rejectedArguments.sku, question);
        return lookup(question);
      },
    });
    assert.equal(await agent.run(question), String(counts[question]));
    assert.deepEqual(reads, [question]);
  }
}
