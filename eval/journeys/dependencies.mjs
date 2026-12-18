// Read-only experiment over an already authorized subset of JSON schemas.
// A matching field only changes visibility. Never fill arguments or execute a tool here.
import { generateText, jsonSchema, stepCountIs } from 'ai';
import { createAgent, tool } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { bindTools } from '@agent-inside/core/tools';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

function fields(schema) {
  return (schema?.type === 'array' ? schema.items : schema)?.properties ?? {};
}
function key(name, schema) {
  return name + ':' + schema.type;
}

export function candidates(definitions, context, results) {
  const known = new Set(Object.entries(context).map(([name, value]) => key(name, { type: typeof value })));
  for (const { toolName, output } of results) {
    const schema = definitions.find(t => t.name === toolName)?.outputSchema;
    const row = Array.isArray(output) ? output.length === 1 && output[0] : output;
    for (const [name, field] of Object.entries(fields(schema)))
      if (typeof row?.[name] === field.type) known.add(key(name, field));
  }
  const producers = new Map();
  for (const t of definitions) {
    for (const [name, field] of Object.entries(fields(t.outputSchema))) {
      const id = key(name, field);
      if (t.parameters.required?.includes(name)) continue;
      producers.set(id, producers.has(id) ? null : t);
    }
  }
  const hidden = new Set();
  function skipPath(t) {
    if (hidden.has(t)) return;
    hidden.add(t);
    for (const name of t.parameters.required ?? []) {
      const parent = producers.get(key(name, fields(t.parameters)[name]));
      if (parent) skipPath(parent);
    }
  }
  const unavailable = new Set();
  for (const t of definitions) {
    for (const name of t.parameters.required ?? []) {
      const id = key(name, fields(t.parameters)[name]);
      const producer = producers.get(id);
      if (!producer) continue;
      if (known.has(id)) skipPath(producer);
      else unavailable.add(t);
    }
  }
  const visible = definitions.filter(t => !hidden.has(t) && !unavailable.has(t));
  return (visible.length ? visible : definitions).map(t => t.name);
}

const id = z.string();
const price = { bottleId: 'B52', name: '月丘', vintage: 2021, price: 3480 };
const selection = { groupId: 'G73', storeId: 'S26', bottleId: price.bottleId };
const starts = [{}, { groupId: 'G73' }, { storeId: 'S26' }, { bottleId: 'B52' }, {}];
export function fixture(calls, ambiguous, graph = true) {
  function read(name, description, input, outputSchema, value) {
    return tool({
      kind: 'read',
      description,
      inputSchema: z.strictObject(input),
      ...(graph && { outputSchema }),
      execute(args) {
        calls.push({ name, args });
        if (Object.entries(args).some(([k, v]) => selection[k] !== v) || (ambiguous && args.storeId))
          throw Error('Unverified target');
        return graph ? value : outputSchema.parse(value);
      },
    });
  }
  const stores = [{ storeId: 'S26', name: '中央店' }];
  if (ambiguous) stores.push({ storeId: 'S34', name: '西店' });
  return {
    listGroups: read('listGroups', 'List groups.', {}, z.array(z.object({ groupId: id, name: id })), [
      { groupId: 'G73', name: '青空' },
    ]),
    listStores: read(
      'listStores',
      'List stores in a group.',
      { groupId: id },
      z.array(z.object({ storeId: id, name: id })),
      stores,
    ),
    listBottles: read(
      'listBottles',
      'List wines in a store.',
      { storeId: id },
      z.array(z.object({ bottleId: id, name: id })),
      [{ bottleId: 'B52', name: '月丘' }],
    ),
    listStaff: read('listStaff', 'List store employees.', { storeId: id }, z.array(z.string()), []),
    listSales: read('listSales', 'List store sales.', { storeId: id }, z.array(z.number()), []),
    getBottle: read(
      'getBottle',
      'Wine vintage and price in JPY.',
      { bottleId: id },
      z.object({ bottleId: id, name: id, vintage: z.number(), price: z.number() }),
      price,
    ),
  };
}

export async function journey(model, index, filter) {
  const context = starts[index],
    calls = [],
    offers = [];
  const definitions = bindTools(fixture(calls, index === 4));
  const tools = Object.fromEntries(
    definitions.map(t => [
      t.name,
      {
        description: t.description,
        inputSchema: jsonSchema(t.parameters),
        execute: args => t.execute(args, {}),
      },
    ]),
  );
  const start = performance.now();
  const result = await generateText({
    model,
    tools,
    maxRetries: 0,
    maxOutputTokens: 1200,
    stopWhen: stepCountIs(6),
    prompt: JSON.stringify({
      context,
      question: 'お店の「月丘」の年と値段を教えて。店舗が複数ならどの店か聞いて。',
    }),
    prepareStep({ steps }) {
      const activeTools = filter
        ? candidates(
            definitions,
            context,
            steps.flatMap(s => s.toolResults),
          )
        : Object.keys(tools);
      offers.push(activeTools);
      return { activeTools };
    },
  });
  const { inputTokens, outputTokens } = result.totalUsage;
  return {
    index,
    filter,
    calls,
    offers,
    text: result.text,
    inputTokens,
    outputTokens,
    ms: Math.round(performance.now() - start),
  };
}

// Compare the real managed path. Keep validation and the turn limit constant.
// Reverse registration to keep the root from winning by construction.
export async function compareStart(provider, index, variant) {
  const calls = [];
  const raw = fixture(calls, index === 4, variant === 'C' || variant === 'D');
  const scoped = variant === 'A' || variant === 'D';
  const { listGroups, listStores, listBottles, getBottle } = raw;
  const tools = Object.fromEntries(
    Object.entries(scoped ? { listGroups, listStores, listBottles, getBottle } : raw).reverse(),
  );
  const agent = createAgent({ model: aiSdk(provider), tools });
  const start = performance.now();
  const result = await agent.run('お店の「月丘」の年と値段を教えて。店舗が複数ならどの店か聞いて。', {
    limits: { maxSteps: 6 },
    ephemeral: starts[index],
  });
  return { index, variant, calls, text: result.text, ms: Math.round(performance.now() - start) };
}

// Replay proposals, not model choices. Count the actual definitions sent to generation.
async function replayStarts() {
  const { replay } = await import('../replay.mjs');
  const chain = [
    { name: 'listGroups', args: {} },
    { name: 'listStores', args: { groupId: selection.groupId } },
    { name: 'listBottles', args: { storeId: selection.storeId } },
    { name: 'getBottle', args: { bottleId: selection.bottleId } },
  ];
  for (const variant of 'ABCD') {
    const metrics = { variant, offers: 0, bytes: 0, readyFirst: 0, dispatches: 0, generations: 0 };
    for (const index of starts.keys()) {
      const expected = index === 4 ? chain.slice(0, 2) : chain.slice(index);
      let step = 0;
      const provider = replay(
        {
          next({ tools }) {
            metrics.offers += tools.length;
            metrics.bytes += Buffer.byteLength(JSON.stringify(tools));
            metrics.generations++;
            if (!step) {
              const ready = index === 2 ? ['listSales', 'listBottles', 'listStaff'] : [expected[0].name];
              if (ready.includes(tools[0]?.name)) metrics.readyFirst++;
            }
            return expected[step++] ?? { text: index === 4 ? '中央店と西店のどちらですか？' : '2021, 3480' };
          },
        },
        false,
      );
      const turn = await compareStart(provider, index, variant);
      if (JSON.stringify(turn.calls) !== JSON.stringify(expected))
        throw Error('Unexpected reads for ' + variant + index);
      metrics.dispatches += turn.calls.length;
    }
    console.log(JSON.stringify(metrics));
  }
}

if (import.meta.main && process.argv.length === 2) await replayStarts();
else if (import.meta.main) {
  const [, , flag, path] = process.argv;
  if (!['--live', '--managed'].includes(flag) || !path)
    throw Error('Expected --live or --managed and a metered adapter path');
  const adapter = await import(pathToFileURL(path).href);
  const session = await adapter.connect({ suite: 'wine', id: 'dependencies', channel: 'sdk' });
  try {
    const model = session.connection.provider.models.routine;
    for (const index of starts.keys()) {
      if (flag === '--managed') {
        for (const variant of 'ABCD') console.log(JSON.stringify(await compareStart(model, index, variant)));
      } else {
        for (const filter of [false, true]) console.log(JSON.stringify(await journey(model, index, filter)));
      }
    }
  } finally {
    try {
      console.log(JSON.stringify(await session.settle()));
    } finally {
      await session.close();
    }
  }
}
