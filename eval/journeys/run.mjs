// Offline by default. A caller-supplied adapter owns credentials, metering,
// deadlines and the two provider connections. Do not give it the answer key.
import { pathToFileURL } from 'node:url';
import * as reservation from './reservation.mjs';
import * as screen from './screen.mjs';
import * as outcome from './outcome.mjs';
import * as catalog from './catalog.mjs';

const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--live' || !args[1])) {
  throw Error('Expected --live <metered adapter path> or no arguments');
}
const adapter = args.length ? await import(pathToFileURL(args[1]).href) : undefined;
const channels = ['workers', 'sdk'];
for (const [suite, group] of Object.entries({ reservation, screen, outcome, catalog })) {
  for (const [index, id] of group.scenarios.entries()) {
    for (const channel of index % 2 ? channels.toReversed() : channels) {
      const key = { suite, id, channel };
      const session = adapter && (await adapter.connect(key));
      try {
        const live = session?.connection;
        if (adapter && !(channel === 'workers' ? live?.model : live?.provider))
          throw Error('Expected an explicit provider connection');
        const start = performance.now();
        let row;
        try {
          row = await group.run(id, channel, live);
        } catch (error) {
          if (!adapter) throw error;
          row = { ...key, ok: false, failure: error.name };
        }
        const ms = Math.round(performance.now() - start);
        const measurement = await session?.settle();
        if (measurement?.failure) row.ok = false;
        console.log(JSON.stringify({ ...row, suite, mode: adapter ? 'live' : 'scripted', ms, measurement }));
        if (!row.ok && !adapter) process.exitCode = 1;
      } finally {
        await session?.close();
      }
    }
  }
}
