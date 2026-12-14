import { AgentInsideModule } from '@agent-inside/nestjs';
import { createAgent, type Provider } from '@agent-inside/core';
import { z } from 'zod';
declare const provider: Provider;
const agent = createAgent({ provider, tools: {} });
AgentInsideModule.forRoot({ agent });
AgentInsideModule.forRootAsync({ useFactory: async () => ({ agent }) });
const turn = await agent.run('stock', { output: z.object({ count: z.number() }) });
if (turn.finishReason === 'completed') turn.output.count.toFixed();
// @ts-expect-error neither service was supplied
AgentInsideModule.forRoot({});
// @ts-expect-error raw provider settings do not form an agent
AgentInsideModule.forRootAsync({ useFactory: () => ({ agent: { provider } }) });
