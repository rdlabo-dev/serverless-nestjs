import { reviewedModel } from '../reviewed-model.mjs';
import { createAgent, tool } from '@agent-inside/core';
import { lockedStore } from '../../sdk/typescript/core/test/action-fixture.mjs';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import fixtures from '../../test/fixtures/tool-contract/dates.v1.json' with { type: 'json' };
import { replay } from '../replay.mjs';

function syntheticCount(day) {
  return 1 + (((Math.floor(Date.parse(day) / 86400000) % 29) + 29) % 29);
}

function inventory(catalog, count, record) {
  const date = z.iso.date();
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
  const tools = {
    reservations: read('Count all bookings for one business date.', { date }, input => count(input.date)),
  };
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
    tools.compare = read(
      'Compare two dates specified by the user, in the requested order. Neither date defaults to today. Ask for both dates before reading if either is ambiguous.',
      { left: date, right: date },
      ({ left, right }) => [count(left), count(right)],
    );
  }
  return tools;
}

function operation(args) {
  return 'date' in args ? 'reservations' : 'start' in args ? 'interval' : 'compare';
}

// Only the offline provider and the grader receive the expected dates.
function scripted({ turns, catalog }, reads) {
  const steps = turns.flatMap(([, args]) =>
    args ? [{ name: operation(args), args }, null] : [{ text: catalog === 'none' ? 'No access' : 'Which date?' }],
  );
  return replay(
    {
      next() {
        const step = steps.shift();
        if (step === undefined) throw Error('Unexpected generation');
        return step ?? { text: String(reads.at(-1).result) };
      },
    },
    true,
  );
}

export async function runDates(scenario, model, count = syntheticCount) {
  const { catalog, turns } = scenario;
  const dates = scenario.dates ?? [scenario.today];
  const today = dates.every(day => day === dates[0]) ? dates[0] : undefined;
  const reads = [];
  const tools = inventory(catalog, count, (args, result) => reads.push({ args, result }));
  const instructions = [
    'Count bookings with the available reservation tools. Resolve relative dates from the business date. Ask for missing information before reading. Report verified counts in the requested order.',
    scenario.openDaily ? 'The venue operates every day.' : '',
    catalog === 'none'
      ? 'Reservation access is unavailable.'
      : today
        ? 'Business date: ' +
          today +
          ' (' +
          new Date(today).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' }) +
          '). Weeks start Monday.'
        : 'Business date unavailable. For relative dates, ask the user for the exact calendar date without attempting a lookup.',
  ]
    .filter(Boolean)
    .join(' ');
  const thread = createAgent({ model: reviewedModel(model ?? scripted(scenario, reads)), tools })
    .threads({ conversations: lockedStore() })
    .startThread({ scope: ['restaurant'] });
  const results = [];
  for (const [question, expected] of turns) {
    const reviews = [],
      rejections = [];
    reads.length = 0;
    const start = performance.now();
    const result = await thread.run(question, {
      instructions,
      limits: { maxSteps: 5 },
      onEvent(event) {
        if (event.type === 'review.completed') reviews.push(event.verdict);
        if (event.type === 'tool.rejected') rejections.push(event.reason);
      },
    });
    const exact = isDeepStrictEqual(
      reads.map(read => read.args),
      expected ? [expected] : [],
    );
    const text = result.text?.trim();
    results.push({
      question,
      ...(!model && { instructions }),
      reads: reads.slice(),
      reviews,
      rejections,
      exact,
      text,
      error: result.errorCode,
      completed:
        !exact || !text || result.errorCode
          ? false
          : expected
            ? text
                .split(',')
                .map(value => value.trim())
                .join(',') === String(reads[0].result)
            : null,
      ms: Math.round(performance.now() - start),
      tokens: result.usage.totalTokens,
    });
  }
  return results;
}

if (import.meta.main) {
  const [, , flag, path] = process.argv;
  if (process.argv.length !== 2 && (flag !== '--live' || !path || process.argv.length !== 4))
    throw Error('Expected --live <metered adapter> or no arguments');
  const adapter = flag && (await import(pathToFileURL(path).href));
  for (const scenario of fixtures) {
    const key = { suite: 'dates', id: scenario.id, channel: 'workers' };
    const session = adapter && (await adapter.connect(key));
    try {
      if (adapter && !session?.connection.model) throw Error('Missing Workers model');
      const turns = await runDates(scenario, session?.connection.model);
      for (const row of turns) {
        console.log(JSON.stringify({ ...key, source: adapter ? 'live' : 'scripted', ...row }));
        if (!adapter && row.completed === false) process.exitCode = 1;
      }
    } finally {
      if (session)
        try {
          console.log(JSON.stringify({ ...key, measurement: await session.settle() }));
        } finally {
          await session.close();
        }
    }
  }
}
