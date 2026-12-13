import { createAgent } from '@agent-inside/core';
import { tools } from './inventory.mjs';
import { localProvider } from './local-provider.mjs';

const agent = createAgent({ provider: localProvider, tools });
const turn = await agent.run(process.argv[2] ?? 'red');
console.log(turn.text);
