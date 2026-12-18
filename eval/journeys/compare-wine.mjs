// Compare only the direct binding. The SDK baseline uses a different transport.
import { pathToFileURL } from 'node:url';
import { run } from './wine.mjs';

const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--live' || !args[1]))
  throw Error('Expected --live <metered adapter path> or no arguments');
const adapter = args.length ? await import(pathToFileURL(args[1]).href) : undefined;

for (const [size, scenario] of adapter
  ? [[3, 'normal']]
  : [
      [3, 'normal'],
      [119, 'normal'],
      [3, 'repair'],
      [3, 'wrongSource'],
    ]) {
  for (const variant of ['A', 'B', 'C']) {
    const session = await adapter?.connect({ suite: 'wine', id: variant, channel: 'workers' });
    try {
      if (adapter && !session?.connection?.model) throw Error('Expected a metered Workers connection');
      const { mode, turns, ok } = await run({ size, variant, scenario, live: session?.connection });
      const measurement = await session?.settle();
      const sum = fn => turns.reduce((n, t) => n + fn(t), 0);
      const tokens = key => (turns.every(t => t[key] != null) ? sum(t => t[key]) : null);
      console.log(
        JSON.stringify({
          mode,
          variant,
          size,
          scenario,
          ok: ok && !measurement?.failure,
          passed: sum(t => Number(t.ok)),
          calls: sum(t => t.calls.length),
          modelCalls: sum(t => t.stages.length),
          inputTokens: tokens('inputTokens'),
          outputTokens: tokens('outputTokens'),
          totalTokens: tokens('totalTokens'),
          requestBytes: sum(t => t.requestBytes),
          toolBytes: sum(t => t.toolBytes.reduce((a, b) => a + b, 0)),
          ms: Math.round(sum(t => t.ms)),
          measurement,
          ...(adapter && { turns }),
        }),
      );
      if (measurement?.failure || ok !== (scenario !== 'wrongSource')) process.exitCode = 1;
    } finally {
      await session?.close();
    }
  }
}
