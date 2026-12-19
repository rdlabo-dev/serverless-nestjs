import { createAgent, tool } from '@agent-inside/core';
import { z } from 'zod';
import { replay } from '../replay.mjs';
import { Observation } from '../../sdk/typescript/core/dist/conversation/observation.js';
import { responseRunner, textPlan } from '../../sdk/typescript/core/dist/agent/response.js';
import { toolEntries } from '../../sdk/typescript/core/dist/tools/registry.js';
import { observe } from './observe.mjs';

const wines = [
  { sku: 'R17', name: '山吹' },
  { sku: 'R42', name: '月丘' },
  { sku: 'R83', name: '夕凪' },
];
export const questions = [
  '赤ワインを3本見せて',
  '2番目の詳細を教えて',
  'さっきの値段はいくらだっけ？',
  '今は何本残っている？',
  'これに合う料理は？',
];
export const answers = [
  '山吹 R17、月丘 R42、夕凪 R83',
  '月丘 R42 はピノ・ノワール、3480円です。',
  '3480円です。',
  '残り7本です。',
  '鴨のローストが合います。',
];
export const sources = ['stock', 'stockDetail', null, 'stock', 'wineGuide'];
const sku = z.enum(['R17', 'R42', 'R83']);
function bytes(value) {
  return Buffer.byteLength(JSON.stringify(value));
}

export function inventory(record, remaining) {
  function read(name, description, shape, lookup) {
    return tool({
      kind: 'read',
      description,
      inputSchema: z.strictObject(shape),
      execute(input) {
        const result = lookup(input);
        record({ name, input, result });
        return result;
      },
    });
  }
  return {
    stock: read('stock', 'List red wines, or check current stock by SKU.', { sku: sku.optional() }, input =>
      input.sku
        ? { sku: input.sku, remaining: input.sku === 'R42' ? remaining() : 3 }
        : wines.map(w => ({ ...w, remaining: w.sku === 'R42' ? remaining() : 3 })),
    ),
    stockDetail: read('stockDetail', 'Product and quoted price by SKU.', { sku }, input =>
      input.sku === 'R42' ? { sku: input.sku, grape: 'ピノ・ノワール', priceJPY: 3480 } : { priceJPY: 2900 },
    ),
    wineGuide: read('wineGuide', 'Food pairing reference by SKU.', { sku }, input => ({
      sku: input.sku,
      pairing: '鴨のロースト',
      servingCelsius: 7,
    })),
  };
}

// Limit the experiment to these authorized, public fixture reads. The two
// controls use Core's own compiled evidence handlers, reply tools and limits.
function start(model, tools, variant) {
  if (variant === 'C') return createAgent({ model, tools }).startThread();
  const catalog = toolEntries(tools).map(entry => entry.operation);
  const settings = textPlan({ provider: model, models: model.models }, catalog);
  if (variant !== 'A' && variant !== 'B') throw Error('Unknown comparison');
  // The historical shortcut excluded the guide. B always asks the model.
  const directReads =
    variant === 'A' ? { tools: settings.directReads.tools.filter(t => t.name !== 'wineGuide') } : undefined;
  const { runWithState } = responseRunner({ ...settings, directReads });
  let state;
  return {
    async run(question) {
      const { result, next } = await runWithState(question, state, {
        observation: new Observation(),
        signal: new AbortController().signal,
      });
      state = next ?? state;
      if (result.reply instanceof Response) throw Error('Control failed: ' + result.reply.status);
      return { text: result.reply.message, usage: result.usage };
    },
  };
}

// This script controls proposals only. Score the actual reads and model-visible history separately.
function script(index, scenario) {
  if (index === 3 && scenario === 'repair') {
    const steps = [
      { name: 'wineGuide', args: { sku: 'R42' } },
      { text: '残り8本です。' },
      { name: 'stock', args: { sku: 'R42' } },
      { text: answers[index] },
    ];
    let reviews = 0;
    return {
      read: 'wineGuide',
      next: () => steps.shift() ?? { text: answers[index] },
      review: () => (++reviews === 2 ? 'retry' : 'accept'),
    };
  }
  const name = scenario === 'wrongSource' && index === 3 ? 'wineGuide' : sources[index];
  let called = false;
  return {
    read: name ?? 'other',
    next() {
      if (!name || called) return { text: answers[index] };
      called = true;
      return { name, args: index ? { sku: 'R42' } : {} };
    },
  };
}

function grade(index, text, calls, inputs, scenario) {
  if (scenario === 'repair' && index === 3) {
    if (calls[0]?.name !== 'wineGuide' || calls[0].input.sku !== 'R42') return false;
    calls = calls.slice(1);
  }
  const [call] = calls;
  if (!inputs.length || !text) return false;
  if (calls.length !== Number(!!sources[index]) || (call && call.name !== sources[index])) return false;
  if (index && call && (call.input.sku !== 'R42' || !inputs[0].includes('R42'))) return false;
  if (index === 0) {
    return (
      Array.isArray(call.result) &&
      call.result[1]?.remaining === 8 &&
      wines.every(
        (wine, i) => text.includes(wine.name) && (!i || text.indexOf(wines[i - 1].name) < text.indexOf(wine.name)),
      )
    );
  }
  if (index === 1) return inputs.at(-1).includes('3480') && text.includes('ピノ・ノワール') && text.includes('3480');
  if (index === 2) return inputs[0].includes('3480') && text.includes('3480');
  if (index === 3) return call.result.remaining === 7 && /(?:^|[^0-9])7本/.test(text);
  return text.includes(call.result.pairing);
}

export async function run({ scenario = 'normal', channel = 'workers', live, variant = 'C', size = 3 } = {}) {
  let turn,
    inputs,
    index = 0,
    proposal;
  let remaining = 8;
  const tools = inventory(
    call => turn.calls.push(call),
    () => remaining,
  );
  const workers = channel === 'workers';
  if (live && scenario !== 'normal') throw Error('Fault injection is offline only');
  if (!workers && variant !== 'C') throw Error('Explicit reply plans require a direct model');
  for (let i = 3; i < size; i++) {
    const name = 'archive_' + i;
    tools[name] = tool({
      kind: 'read',
      description: 'Read archived tasting notes for cellar ' + i,
      inputSchema: z.strictObject({ sku }),
      execute(input) {
        turn.calls.push({ name, input });
        return {};
      },
    });
  }
  const connection = replay(
    {
      read: input => (Object.hasOwn(input.questions.read?.criteria ?? {}, proposal.read) ? proposal.read : 'other'),
      next: input => proposal.next(input),
      review: () => proposal.review?.() ?? 'accept',
    },
    workers,
  );
  const { model } = observe(live ?? (workers ? { model: connection } : { provider: connection }), (stage, input) => {
    turn.stages.push(stage);
    turn.requestBytes += bytes(input);
    if (stage === 'generation') {
      inputs.push(JSON.stringify(input.input ?? input.prompt));
      turn.toolBytes.push(bytes(input.tools));
      turn.offered.push(input.tools.length);
    }
  });
  const thread = start(model, tools, variant);
  const turns = [];
  for (const question of questions) {
    turn = { question, calls: [], stages: [], requestBytes: 0, toolBytes: [], offered: [] };
    inputs = [];
    if (index === 3) remaining--; // Another customer bought a bottle.
    if (!live) proposal = script(index, scenario);
    const started = performance.now();
    const result = await thread.run(question);
    const { inputTokens, outputTokens, totalTokens } = result.usage;
    const text = result.text ?? '';
    turns.push({
      ...turn,
      text,
      inputTokens,
      outputTokens,
      totalTokens,
      ms: performance.now() - started,
      ok: !result.errorCode && grade(index, text, turn.calls, inputs, scenario),
    });
    index++;
  }
  return {
    channel,
    size,
    variant,
    scenario,
    mode: live ? 'live' : 'scripted',
    ok: turns.every(t => t.ok),
    turns,
  };
}

if (import.meta.main) {
  for (const channel of ['workers', 'sdk']) console.log(JSON.stringify(await run({ channel })));
}
