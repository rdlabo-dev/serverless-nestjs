// Native tool-calling control. Only the offline script and the grader see expected dates.
import { generateText, jsonSchema, stepCountIs } from 'ai';
import { tool } from '@agent-inside/core';
import { bindTools } from '@agent-inside/core/tools';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import fixtures from '../../test/fixtures/tool-contract/dates.v1.json' with { type: 'json' };
import { replay } from '../replay.mjs';

function count(day) {
  return 1 + (((Math.floor(Date.parse(day) / 86400000) % 29) + 29) % 29);
}

function inventory(catalog, relative, record) {
  const date = relative ? z.iso.date() : z.iso.date().meta({ relative: false });
  function read(description, fields, lookup) {
    return tool({
      kind: 'read',
      description,
      inputSchema: z.strictObject(fields),
      execute(input) {
        const result = lookup(input);
        record(input, result);
        return result;
      },
    });
  }
  if (catalog === 'none') return {};
  const tools = { reservations: read('Count reservations on one day.', { date }, input => count(input.date)) };
  if (catalog === 'many') {
    tools.interval = read(
      'Total reservations over an inclusive interval.',
      { start: date, end: date },
      ({ start, end }) => {
        const days = (Date.parse(end) - Date.parse(start)) / 86400000;
        if (days < 0 || days > 365) return { error: 'Invalid interval' };
        let total = 0;
        for (let i = 0; i <= days; i++)
          total += count(new Date(Date.parse(start) + i * 86400000).toISOString().slice(0, 10));
        return total;
      },
    );
    tools.compare = read('Compare two individual dates.', { left: date, right: date }, ({ left, right }) => [
      count(left),
      count(right),
    ]);
  }
  return tools;
}

function operation(args) {
  return 'date' in args ? 'reservations' : 'start' in args ? 'interval' : 'compare';
}

export async function runDates(model, scenario, mode, report) {
  const { today, zone, now, catalog, turns } = scenario;
  const relative = mode === 'bound' && !!today;
  const messages = [];
  const facts =
    catalog === 'none'
      ? ''
      : today
        ? 'Business date: ' +
          today +
          '. Weeks start Monday. ' +
          (zone ? 'Venue: ' + zone + '. Current instant: ' + now : '')
        : scenario.dates
          ? 'Conflicting business dates: ' + scenario.dates.join(', ')
          : 'Unknown business date.';
  const instruction =
    'Use authorized tools for reservation counts. Reply with the count only, or two comma-separated counts for comparisons. Ask for missing information instead of guessing. If access is unavailable, say so.';
  for (const [question, expected] of turns) {
    const reads = [];
    const definitions = inventory(catalog, relative, (args, result) => reads.push({ args, result }));
    const tools = Object.fromEntries(
      bindTools(definitions).map(({ name, description, parameters, execute }) => [
        name,
        {
          description,
          inputSchema: jsonSchema(parameters),
          execute: input => execute(input, { context: {}, calendar: { today, timeZone: zone } }),
        },
      ]),
    );
    messages.push({ role: 'user', content: question });
    const start = performance.now();
    const result = await generateText({
      model,
      messages,
      tools,
      maxRetries: 0,
      maxOutputTokens: 600,
      stopWhen: stepCountIs(4),
      prepareStep: ({ stepNumber }) => ({
        system: stepNumber && mode !== 'repeat' ? instruction : instruction + ' ' + facts,
      }),
    });
    messages.push(...result.response.messages);
    const calls = result.steps.flatMap(step => step.toolCalls.map(({ toolName, input }) => ({ toolName, input })));
    const wrongReads = reads.filter(read => !isDeepStrictEqual(read.args, expected)).length;
    const exact = expected
      ? calls.length === 1 && calls[0].toolName === operation(expected) && reads.length === 1 && !wrongReads
      : calls.length === 0 && !reads.length;
    const answer = reads[0]?.result;
    const text = result.text.trim();
    report({
      question,
      calls,
      reads,
      wrongReads,
      extraCalls: Math.max(0, calls.length - Number(!!expected)),
      exact,
      text,
      completed:
        !exact || !text
          ? false
          : expected
            ? text
                .split(',')
                .map(value => value.trim())
                .join(',') === String(answer)
            : null,
      steps: result.steps.length,
      ms: Math.round(performance.now() - start),
      tokens: result.totalUsage.totalTokens,
    });
  }
}

export function scripted(scenario, mode) {
  const steps = scenario.turns.flatMap(([, args, bound]) => {
    if (!args) return [{ text: scenario.catalog === 'none' ? 'No access' : 'Which date?' }];
    const input = mode === 'bound' && bound ? bound : args;
    return [
      { name: operation(args), args: input },
      ({ prompt }) => ({ text: String(prompt.at(-1).content[0].output.value) }),
    ];
  });
  return replay({
    next(input) {
      const step = steps.shift();
      return typeof step === 'function' ? step(input) : step;
    },
  }).model('routine');
}

if (import.meta.main) {
  const [, , flag, path, variant, only] = process.argv;
  const modes = ['context', 'repeat', 'bound'];
  const scenarios = fixtures.filter(row => !only || row.id === only);
  if (
    process.argv.length > 2 &&
    (flag !== '--live' || !path || !modes.includes(variant) || !scenarios.length || process.argv.length > 6)
  )
    throw Error('Expected --live <metered adapter> context|repeat|bound [scenario]');
  const adapter = flag && (await import(pathToFileURL(path).href));
  for (const mode of adapter ? [variant] : modes)
    for (const scenario of scenarios) {
      const key = { suite: 'dates', id: scenario.id, mode, channel: 'sdk' };
      const session = adapter && (await adapter.connect(key));
      const log = row => console.log(JSON.stringify({ ...key, source: adapter ? 'live' : 'scripted', ...row }));
      try {
        const model = adapter ? session.connection.provider.models.routine : scripted(scenario, mode);
        await runDates(model, scenario, mode, row => {
          log(row);
          if (!adapter && (!row.exact || row.completed === false)) process.exitCode = 1;
        });
      } finally {
        if (session) {
          try {
            log({ measurement: await session.settle() });
          } finally {
            await session.close();
          }
        }
      }
    }
}
