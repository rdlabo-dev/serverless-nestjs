// Offline payload audit. Measure serialized SDK inputs before provider framing.
import assert from 'node:assert/strict';
import prompts from '../sdk/typescript/core/dist/loop/prompts.js';
import { recallTurns } from '../sdk/typescript/core/dist/context/recall.js';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { tool } from '@agent-inside/core';
import { lookup } from '../examples/typescript/support/inventory.mjs';
import { skuProvider, formatStock } from '../examples/typescript/support/local-provider.mjs';

function bytes(value) {
  return Buffer.byteLength(JSON.stringify(value));
}
for (const [size, selected] of [
  [1, true],
  [119, true],
  [119, false],
]) {
  const provider = skuProvider('stock', formatStock);
  const model = provider.models.routine;
  const generate = model.doGenerate;
  const decide = provider.jev;
  const stages = [];
  const systems = [];
  model.doGenerate = async request => {
    const { prompt, tools = [] } = request;
    systems.push(prompt.filter(m => m.role === 'system'));
    stages.push({
      stage: 'generate',
      promptBytes: bytes(prompt),
      names: tools.map(t => t.name),
      schemaBytes: bytes(tools),
    });
    return generate(request);
  };
  provider.jev = async request => {
    stages.push({ stage: request.questions.review ? 'review' : 'classify', promptBytes: bytes(request) });
    const result = await decide(request);
    if (!selected && result.answers.read) result.answers.read.choice = 'other';
    return result;
  };
  const tools = Object.fromEntries(
    Array.from({ length: size }, (_, index) => [
      index ? 'lookup' + index : 'stock',
      tool({ ...lookup, execute: ({ sku }) => ({ sku, count: 12 }) }),
    ]),
  );
  const agent = createAgent({ model: aiSdk(provider), tools });
  const result = await agent.run('red');
  assert.equal(result.text, 'red: 12 bottles');
  const generations = stages.filter(s => s.stage === 'generate');
  assert.deepEqual(
    generations.map(s => s.names),
    [selected ? ['stock'] : Object.keys(tools), Object.keys(tools)],
  );
  assert.equal(systems[0].length, 1);
  const [base] = systems[0];
  assert.ok(!base.content.includes(prompts.completedRead));
  assert.deepEqual(systems[1], [{ ...base, content: base.content + ' ' + prompts.completedRead }]);
  console.log(
    JSON.stringify({
      size,
      selected,
      stages: stages.map(({ names, ...stage }) => ({ ...stage, definitions: names?.length })),
    }),
  );
}

// Compare the evidence made available to a model, independently of its answer.
// The same summary and latest exchange are available in both arms. Only
// keyword recall can add an older exchange across the gap.
const samples = [
  [
    'shared phrasing',
    'What happened to my reservation?',
    ['Your reservation was cancelled.', 'What happened to my delivery?'],
    'Your reservation was cancelled.',
  ],
  ['specific term', 'parcel?', ['parcel 123', 'shipping costs'], 'parcel 123'],
  [
    'later correction',
    'France?',
    ['France only', 'Budget 300', 'Four guests', 'Italy only'],
    'Italy only',
    ['Italy only'],
  ],
];
for (const [name, question, archive, expected, summary = []] of samples) {
  const { archived, recent } = recallTurns([...archive, 'latest'], question, {
    activeBudget: 1,
    startsTurn: () => true,
    searchable: row => row,
    project: row => row,
  });
  const visible = [...summary, ...recent, question];
  console.log(
    JSON.stringify({
      name,
      summaryAndRecent: visible.includes(expected),
      withRecall: [...archived, ...visible].includes(expected),
      additionalContext: archived,
    }),
  );
}
