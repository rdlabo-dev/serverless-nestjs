import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { createAgent } from '@agent-inside/core';
import { workersProvider } from '@agent-inside/core/cloudflare';
import { fixture, grade, instructions, tasks } from '../../eval/cases.mjs';
import { replay, script } from '../../eval/replay.mjs';
import { amount } from '../../packages/core/dist/usage/decimal.js';
import { direct } from './direct.mjs';

// Invalid proposals can stop a turn before it returns a usage object.
// Use the same provider receipts for both engines, including failed attempts.
function sum(rows, field) {
  if (!rows.length || rows.some(row => row[field] == null)) return null;
  return Number(amount(rows.map(row => [row[field], 1])));
}

function reported(sample) {
  const usage = sample?.usage ?? sample;
  return {
    tokens: usage?.usageStatus === 'unknown' ? null : usage?.tokens ?? null,
    inputTokens: usage?.inputTokens, cachedInputTokens: usage?.cachedInputTokens,
    outputTokens: usage?.outputTokens, cost: usage?.cost ?? null,
  };
}

// One fixed model. Suppress automatic routing and read hints in Core.
function fixed(base, model, events, wire) {
  const models = { routine: model, reasoning: model, advanced: model };
  return Object.assign(() => {
    const client = base(models);
    return {
      async transport(query, selected) {
        wire?.push(structuredClone({ input: query.input, model: query.model, required: query.required,
          tools: query.tools.map(({ name, description, parameters }) => ({ name, description, parameters })) }));
        const result = await client.transport(query, selected);
        events.push({ stage: 'generate', ...reported(result), status: result.status,
          rejection: result.rejection, failure: result.reason,
          proposals: result.calls?.map(({ name, args }) => ({ name, day: args?.day })) });
        return result;
      },
      async jev(input, signal) {
        if (input.questions.difficulty) return {
          answers: { difficulty: { type: 'choice', choice: 'routine', confidence: 1 } },
          tokens: 0, cost: 0,
        };
        wire?.push(structuredClone(input));
        const result = await client.jev(input, signal);
        events.push({ stage: 'review', ...reported(result), verdict: result?.answers?.review?.choice ?? null });
        return result;
      },
    };
  }, { models });
}

const engines = {
  core: ({ question, signal, ...options }, onRejected) => createAgent({
    ...options,
    onEvent(event) {
      if (event.type === 'tool.rejected' && event.reason !== 'review_rejected' && event.reason !== 'budget_exceeded')
        onRejected(event.reason);
    },
  }).run(question, { signal }),
  rust: (options, onRejected) => direct({ ...options, onRejected }),
};

async function runCase(task, engine, { binding, gateway, model, limits }, wire) {
  const calls = [], events = [];
  const base = binding ? workersProvider(binding, gateway, { deadlineMs: 60000 })
    : replay(task.expected.ask ? {
      next: () => ({ name: 'ask_user', args: { message: JSON.stringify(task.expected), options: [], clarification: 'none' } }),
    } : script(task, calls, limits.maxParallelReads), true);
  const provider = fixed(base, model, events, wire);
  const tools = fixture(task, calls);
  const question = task.context + '\n' + task.question;
  const signal = AbortSignal.timeout(60000);
  const start = performance.now();
  // Keep one reason per proposal, even if the transport reported it first.
  function onRejected(reason) {
    const generation = events.at(-1);
    if (generation?.stage === 'generate') generation.rejection ??= reason;
  }
  let text, error;
  try {
    ({ text, errorCode: error } = await engines[engine]({ question, signal, provider, tools, instructions, limits }, onRejected));
  } catch (e) {
    if (!binding) throw e;
    error = signal.aborted ? 'timeout' : typeof e === 'string' ? e : e?.code ?? e?.name ?? 'error';
  }
  const ms = Math.round(performance.now() - start);
  const judged = grade(task, text, calls);
  const terminal = text && events.findLast(e => e.stage === 'generate')?.proposals?.[0]?.name;
  const expected = task.expected.ask ? 'ask_user' : 'answer_question';
  return { id: task.id, engine, ...judged, terminal, success: !error && judged.success && terminal === expected, error,
    unnecessaryQuestion: judged.unnecessaryQuestion || (!task.expected.ask && terminal === 'ask_user'),
    tokens: sum(events, 'tokens'), cost: sum(events, 'cost'), ms, calls, events };
}

export async function compare(session, gateway, model = 'offline', maxParallelReads = 1) {
  const limits = { maxSteps: 5, maxTokens: 12000, maxParallelReads };
  // A local QA budget exception must stop the comparison even when the
  // provider turns it into an unavailable inference.
  let failed = false;
  const binding = session && {
    gateway: session.gateway?.bind(session),
    async run(...args) {
      if (failed) throw Error('QA session stopped');
      try {
        return await session.run(...args);
      } catch (error) {
        failed = true;
        throw error;
      }
    },
  };
  const config = { binding, gateway, model, limits };
  const rows = [];
  for (const [index, task] of tasks.entries()) {
    const wires = session ? undefined : { core: [], rust: [] };
    for (const engine of index % 2 ? ['rust', 'core'] : ['core', 'rust']) {
      await session?.startTurn?.({ id: task.id, engine, maxParallelReads });
      rows.push(await runCase(task, engine, config, wires?.[engine]));
      if (failed) throw Error('QA binding failed. Check local authentication, budget and model. Discard this run.');
    }
    if (wires) assert.deepEqual(wires.rust, wires.core, task.id);
  }
  return rows;
}

export function summary(rows) {
  return Object.keys(engines).map(engine => {
    const sample = rows.filter(row => row.engine === engine);
    const successes = sample.filter(row => row.success).length;
    const times = sample.map(row => row.ms).sort((a, b) => a - b);
    const cost = sum(sample, 'cost');
    return { engine, tasks: sample.length, successes, cost,
      costPerSuccess: successes && cost !== null ? cost / successes : null,
      p95ms: times[Math.ceil(times.length * 0.95) - 1] };
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values: { live, parallel }, positionals: args } = parseArgs({
    options: { live: { type: 'boolean' }, parallel: { type: 'boolean' } }, allowPositionals: true,
  });
  if (live ? args.length !== 3 || !args.every(s => s.trim()) : args.length)
    throw Error('Expected --live <local QA module> <gateway ID> <OpenAI model ID>');
  const [adapter, gateway, model] = args;
  const session = live ? await (await import(pathToFileURL(adapter).href)).connect() : undefined;
  try {
    if (live && (typeof session?.run !== 'function' || typeof session?.close !== 'function'))
      throw Error('Expected a Workers AI session with run and close');
    const maxParallelReads = parallel ? 2 : 1;
    const rows = await compare(session, gateway, model, maxParallelReads);
    console.log(JSON.stringify({ source: live ? 'cloudflare' : 'offline', model, maxParallelReads,
      summary: summary(rows), rows }, null, 2));
  } finally {
    await session?.close?.();
  }
}
