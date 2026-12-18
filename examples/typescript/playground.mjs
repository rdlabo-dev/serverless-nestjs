import { authorizedTools } from '@agent-inside/core';
import { printEvent } from './support/trace.mjs';
import { createInterface } from 'node:readline';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { tools } from './support/inventory.mjs';

async function connect(mode) {
  switch (mode) {
    case undefined:
      return (await import('./support/local-provider.mjs')).localProvider;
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

const args = process.argv.slice(2);
const shared = args.includes('--shared');
const modes = args.filter(arg => arg === '--openrouter' || arg === '--vercel');
const [mode] = modes;
const positional = args.filter(arg => !arg.startsWith('--'));
if (
  modes.length > 1 ||
  positional.length > (shared && !mode ? 1 : 0) ||
  args.length !== Number(shared) + modes.length + positional.length
)
  throw new Error('Use [--shared [read]] offline or [--shared] --openrouter|--vercel for paid requests');

const staff = shared ? await import('./support/staff.mjs') : undefined;
const name = positional[0] ?? 'stock';
const provider = staff && !mode ? staff.offlineRead(name).provider : await connect(mode);
const agent = staff
  ? createAgent({ model: aiSdk(provider), tools: authorizedTools(staff.auth, staff.tools) })
  : createAgent({ model: aiSdk(provider), tools });
function start() {
  return staff ? agent.startThread({ principal: staff.principal }) : agent.startThread();
}
let thread = start();
if (staff) console.log('Shared reads', mode ? Object.keys(staff.tools).join(', ') : name);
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
    thread = start();
    console.log('New conversation');
  } else if (message) {
    try {
      const turn = await thread.run(message, {
        onEvent: printEvent,
        instructions: staff ? undefined : 'Use stock for inventory questions.',
      });
      if (turn.finishReason === 'completed') console.log(turn.text);
      else console.error(turn.errorCode, turn.text);
    } catch {
      console.error('Turn failed. Check provider credentials and limits.');
      process.exitCode = 1;
    }
  }
  if (process.stdin.isTTY) lines.prompt();
}
