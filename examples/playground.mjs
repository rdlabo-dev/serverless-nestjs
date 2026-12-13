import { createInterface } from 'node:readline';
import { createAgent } from '@agent-inside/core';
import { tools } from './inventory.mjs';

async function connect(mode) {
  switch (mode) {
    case undefined:
      return (await import('./local-provider.mjs')).localProvider;
    case '--openrouter': {
      const key = process.env.OPENROUTER_API_KEY;
      if (!key) throw new Error('Set OPENROUTER_API_KEY');
      return (await import('@agent-inside/core/openrouter')).openRouter(key);
    }
    case '--vercel': {
      const key = process.env.AI_GATEWAY_API_KEY;
      if (!key) throw new Error('Set AI_GATEWAY_API_KEY');
      return (await import('@agent-inside/core/vercel')).vercelGateway(key);
    }
    default:
      throw new Error('Expected --openrouter or --vercel, or no flag for offline mode');
  }
}

const mode = process.argv[2];
const provider = await connect(mode);
const agent = createAgent({ provider, tools, instructions: 'Use stock for inventory questions.' });
let thread = agent.startThread();
console.log(
  mode
    ? 'Paid model requests enabled ' + mode
    : 'Offline • scripted model and review • simulated tokens • enter a SKU (red or blue)',
);
console.log('/new starts a fresh conversation. /exit quits.');
const lines = createInterface({ input: process.stdin, output: process.stdout });
if (process.stdin.isTTY) lines.prompt();
for await (const line of lines) {
  const message = line.trim();
  if (message === '/exit') break;
  if (message === '/new') {
    thread = agent.startThread();
    console.log('New conversation');
  } else if (message) {
    try {
      const turn = await thread.run(message);
      if (turn.finishReason === 'completed') console.log(turn.text);
      else console.error(turn.errorCode, turn.text);
      console.log(
        turn.trace.map((entry) => (entry.stage === 'tool' ? entry.name : entry.stage)).join(' → '),
        '·',
        turn.usage.totalTokens,
        'tokens',
      );
    } catch {
      console.error('Turn failed. Check provider credentials and limits.');
      process.exitCode = 1;
    }
  }
  if (process.stdin.isTTY) lines.prompt();
}
