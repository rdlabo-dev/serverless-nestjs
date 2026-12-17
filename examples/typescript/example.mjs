import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { tools } from './support/inventory.mjs';
import { localProvider as provider } from './support/local-provider.mjs';

const agent = createAgent({ model: aiSdk(provider), tools });
const result = await agent.run(process.argv[2] ?? 'red');
console.log(result.text);
