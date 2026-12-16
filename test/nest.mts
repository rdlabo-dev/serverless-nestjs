import { AgentInsideModule } from '@agent-inside/nestjs';
import { createAgent, type Provider } from '@agent-inside/core';
import { z } from 'zod';
declare const provider: Provider;
const agent = createAgent({ model: provider, tools: {} });
AgentInsideModule.forRoot({ agent });
const mcp = { async handle() { return new Response(); } };
AgentInsideModule.forRootAsync({ provides: ['agent'], useFactory: async () => ({ agent }) });
AgentInsideModule.forRootAsync({ provides: ['mcp'], useFactory: () => ({ mcp }) });
AgentInsideModule.forRootAsync({ provides: ['mcp', 'agent'] as const, useFactory: () => ({ agent, mcp }) });
const turn = await agent.run('stock', { output: z.object({ count: z.number() }) });
if (turn.finishReason === 'completed') turn.output.count.toFixed();
// @ts-expect-error neither service was supplied
AgentInsideModule.forRoot({});
// @ts-expect-error raw provider settings do not form an agent
AgentInsideModule.forRootAsync({ provides: ['agent'], useFactory: () => ({ agent: { provider } }) });
// @ts-expect-error async services must be declared before bootstrap
AgentInsideModule.forRootAsync({ useFactory: () => ({ agent }) });
// @ts-expect-error missing declared MCP server
AgentInsideModule.forRootAsync({ provides: ['agent', 'mcp'], useFactory: async () => ({ agent }) });
// @ts-expect-error undeclared MCP server
AgentInsideModule.forRootAsync({ provides: ['agent'], useFactory: () => ({ agent, mcp }) });
// @ts-expect-error repeated declaration
AgentInsideModule.forRootAsync({ provides: ['agent', 'agent'], useFactory: () => ({ agent }) });
