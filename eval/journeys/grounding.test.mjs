import assert from 'node:assert/strict';
import test from 'node:test';
import { probes, report } from './grounding.mjs';

const rows = await probes();
test('only the completed price source accompanies the answer review', () => {
  const price = rows.filter(row => row.name === 'price' && row.expected);
  const { input } = price.find(row => row.variant === 'source');
  assert.deepEqual(input.state.observations.at(-1).content[0].output.value, { priceJPY: 3480 });
  assert.deepEqual(Object.keys(input.state.sources), ['register']);
  assert.match(input.state.sources.register, /消費税込み/);
  const reference = rows.find(row => row.name === 'reference' && row.variant === 'source');
  assert.doesNotMatch(JSON.stringify(reference.input.state.sources), /消費税込み/);
});
test('controls change only the intended evidence and guidance, with a matched false claim', () => {
  assert.equal(rows.length, 48);
  for (const name of new Set(rows.map(row => row.name))) {
    const controls = rows.filter(row => row.name === name);
    for (const expected of [true, false]) {
      const byVariant = Object.fromEntries(
        controls.filter(row => row.expected === expected).map(row => [row.variant, row.input]),
      );
      const { current, guidance, source, combined } = byVariant;
      assert.deepEqual(current.state, guidance.state);
      assert.deepEqual(source.state, combined.state);
      assert.deepEqual(current.questions, source.questions);
      assert.deepEqual(guidance.questions, combined.questions);
      assert.notDeepEqual(current.questions, combined.questions);
      const { sources, ...state } = source.state;
      assert.deepEqual(state, current.state);
      if (name === 'hidden') {
        assert.equal(sources, undefined);
        assert.doesNotMatch(JSON.stringify(source), /local\(|店頭で今すぐ販売できる/);
      } else assert.equal(Object.keys(sources).length, 1);
    }
    for (const row of controls.filter(r => r.expected)) {
      const negative = controls.find(r => !r.expected && r.variant === row.variant);
      const copy = structuredClone(row.input);
      assert.notEqual(copy.state.proposal.answer, negative.input.state.proposal.answer);
      copy.state.proposal.answer = negative.input.state.proposal.answer;
      assert.deepEqual(copy, negative.input);
    }
  }
});

test('a false approval cannot offset a false rejection or a missing verdict', () => {
  const outcomes = rows.map(({ variant, name, expected }) => ({
    variant,
    name,
    expected,
    choice: expected ? 'accept' : 'retry',
    ms: 10,
    usage: { microUSD: 2 },
  }));
  const source = outcomes.filter(r => r.variant === 'source');
  source[0].choice = 'retry';
  source[1].choice = 'accept';
  source[2].usage = { failure: 'pending' };
  const { after } = report(outcomes).source;
  assert.deepEqual(
    after.failures.map(([, reason]) => reason),
    ['false-rejection', 'false-approval', 'unmeasured'],
  );
  assert.equal(after.microUSDPerSuccess, null);
  assert.throws(() => report(outcomes.slice(1)));
  assert.throws(() => report(outcomes.with(1, outcomes[0])));
});

test('the model receives the actual source and no evaluation labels', async () => {
  const { judge } = await import('./review-reads.mjs');
  const { MockLanguageModelV3 } = await import('ai/test');
  const row = rows.find(r => r.name === 'price' && r.variant === 'source' && !r.expected);
  let sent;
  const model = new MockLanguageModelV3({
    async doGenerate({ prompt }) {
      sent = JSON.parse(prompt.at(-1).content[0].text);
      return {
        content: [{ type: 'text', text: '{"review":"retry"}' }],
        finishReason: { unified: 'stop' },
        usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
        warnings: [],
      };
    },
  });
  const result = await judge(model, row);
  assert.deepEqual(sent, JSON.parse(JSON.stringify(row.input)));
  assert.equal(result.correct, true);
  assert.equal(result.choice, 'retry');
});
