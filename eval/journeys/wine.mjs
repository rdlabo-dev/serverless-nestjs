import { createAgent, tool } from '@agent-inside/core';
import { z } from 'zod';
import { replay } from '../replay.mjs';
import { observe } from './observe.mjs';

const wines = [
  { sku: 'R17', name: '山吹' },
  { sku: 'R42', name: '月丘' },
  { sku: 'R83', name: '夕凪' },
];
const questions = [
  '赤ワインを3本見せて', '2番目の詳細を教えて', 'さっきの値段はいくらだっけ？',
  '今は何本残っている？', 'これに合う料理は？',
];
const answers = ['山吹 R17、月丘 R42、夕凪 R83', '月丘 R42 はピノ・ノワール、3480円です。',
  '3480円です。', '残り7本です。', '鴨のローストが合います。'];
const sources = ['stock', 'stockDetail', null, 'stock', 'wineGuide'];
const sku = z.enum(['R17', 'R42', 'R83']);
const bytes = value => Buffer.byteLength(JSON.stringify(value));

function inventory(record, remaining) {
  function read(name, description, shape, lookup) {
    return tool({ kind: 'read', description, inputSchema: z.strictObject(shape), execute(input) {
      const result = lookup(input);
      record({ name, input, result });
      return result;
    } });
  }
  return {
    stock: read('stock', 'List red wines, or check current stock by SKU.', { sku: sku.optional() },
      input => input.sku ? { sku: input.sku, remaining: input.sku === 'R42' ? remaining() : 3 } : wines.map(w => ({ ...w, remaining: w.sku === 'R42' ? remaining() : 3 }))),
    stockDetail: read('stockDetail', 'Product and quoted price by SKU.', { sku },
      input => input.sku === 'R42' ? { sku: input.sku, grape: 'ピノ・ノワール', priceJPY: 3480 } : { priceJPY: 2900 }),
    wineGuide: read('wineGuide', 'Food pairing reference by SKU.', { sku },
      input => ({ sku: input.sku, pairing: '鴨のロースト', servingCelsius: 7 })),
  };
}

// This script controls proposals only. Score the actual reads and model-visible history separately.
function script(index, wrongSource) {
  const name = wrongSource && index === 3 ? 'wineGuide' : sources[index];
  let called = false;
  return { read: name ?? 'other', next() {
    if (!name || called) return { text: answers[index] };
    called = true;
    return { name, args: index ? { sku: 'R42' } : {} };
  } };
}

function grade(index, text, calls, inputs) {
  const [call] = calls;
  if (!inputs.length) return false;
  if (calls.length !== Number(!!sources[index]) || (call && call.name !== sources[index])) return false;
  if (index && call && (call.input.sku !== 'R42' || !inputs[0].includes('R42'))) return false;
  if (index === 0) return Array.isArray(call.result) && call.result[1]?.remaining === 8 && wines.every((wine, i) => text.includes(wine.name) &&
    (!i || text.indexOf(wines[i - 1].name) < text.indexOf(wine.name)));
  if (index === 1) return inputs.at(-1).includes('3480') && text.includes('ピノ・ノワール') && text.includes('3480');
  if (index === 2) return inputs[0].includes('3480') && text.includes('3480');
  if (index === 3) return call.result.remaining === 7 && /(?:^|[^0-9])7本/.test(text);
  return text.includes(call.result.pairing);
}

export async function run({ wrongSource = false, channel = 'workers', live } = {}) {
  let turn, inputs, index = 0, proposal;
  let remaining = 8;
  const tools = inventory(call => turn.calls.push(call), () => remaining);
  const workers = channel === 'workers';
  const connection = replay({ read: () => proposal.read, next: input => proposal.next(input) }, workers);
  const { model } = observe(live ?? (workers ? { model: connection } : { provider: connection }), (stage, input) => {
    turn.stages.push(stage);
    turn.requestBytes += bytes(input);
    if (stage === 'generation') {
      inputs.push(JSON.stringify(input.input ?? input.prompt));
      turn.toolBytes.push(bytes(input.tools));
    }
  });
  const thread = createAgent({ model, tools }).startThread();
  const turns = [];
  for (const question of questions) {
    turn = { question, calls: [], stages: [], requestBytes: 0, toolBytes: [] };
    inputs = [];
    if (index === 3) remaining--; // Another customer bought a bottle.
    if (!live) proposal = script(index, wrongSource);
    const start = performance.now();
    const result = await thread.run(question);
    const { inputTokens, outputTokens, totalTokens } = result.usage;
    const text = result.text ?? '';
    turns.push({ ...turn, text, inputTokens, outputTokens, totalTokens, ms: performance.now() - start,
      ok: !result.errorCode && grade(index, text, turn.calls, inputs) });
    index++;
  }
  return { channel, mode: live ? 'live' : 'scripted', ok: turns.every(t => t.ok), turns };
}

if (import.meta.main) {
  for (const channel of ['workers', 'sdk']) console.log(JSON.stringify(await run({ channel })));
}
