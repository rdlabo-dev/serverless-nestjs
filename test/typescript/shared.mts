import { createAgent, tool, type Provider, type ToolContext } from '@agent-inside/core';
import { createAuth, type TokenStore } from '@agent-inside/auth';
import { ToolKind } from '@agent-inside/core';

import { createMcpServer, type AuthenticatedMcpServerOptions } from '@agent-inside/mcp';
import { z } from 'zod';

declare const storage: TokenStore;

export const tools = {
  inventory: tool({
    enabled: true,
    kind: ToolKind.Read,
    description: 'Look up stock',
    outputSchema: z.object({ sku: z.string(), count: z.number() }),
    inputSchema: z.object({ sku: z.string() }),
    execute: ({ sku }, { context }: ToolContext<{ count: number }>) => ({ sku, count: context.count }),
  }),
};
async function authorize() {
  return {
    context: { count: 12 },
    scopes: ['inventory.read'] as const,
    accessVersion: '1',
  };
}
const resource = createAuth({ authorize, resource: 'https://example.com/mcp', storage });
const auth = {
  async authenticate(request: Request) {
    const grant = await resource.authenticate(request);
    if (grant instanceof Response) return grant;
    if (!grant.scopes.includes('inventory.read')) return new Response(null, { status: 403 });
    return { context: grant.context, accessVersion: grant.accessVersion };
  },
};
const options = { name: 'inventory', version: '1', tools, auth } satisfies AuthenticatedMcpServerOptions<typeof tools>;
export const mcp = createMcpServer(options);

declare const provider: Provider;
export const agent = createAgent({ model: provider, tools });

// @ts-expect-error Only explicitly shared entries exist.
void tools.local;
export const screen = createAgent({
  model: provider,
  tools,
});
const definition = { description: 'Inventory', inputSchema: z.object({ sku: z.string() }) };
export const read = tool({ ...definition, kind: ToolKind.Read, execute: ({ sku }) => sku });
export const write = tool({
  ...definition,
  kind: ToolKind.Action,
  approval: 'not_required',
  execute: () => true,
});
export const proposal = tool({ ...definition, kind: ToolKind.Proposal });
import { asTool, type ReadAgent, type ActionAgent } from '@agent-inside/core';
import { bindTools } from '@agent-inside/core/tools';
declare const child: ReadAgent;
declare const writer: ActionAgent<'reserve'>;
const delegated = {
  wine: asTool(child, { description: 'Find wine' }),
} satisfies import('@agent-inside/core').AgentTools;
createAgent({ model: provider, tools: delegated });
// @ts-expect-error A standalone invocation has no parent run.
bindTools(delegated);
// @ts-expect-error MCP cannot register a delegated read even inside a mixed catalog.
createMcpServer({ name: 'wine', version: '1', tools: { ...tools, ...delegated } });
const actionTools = {
  reserve: asTool(writer, { description: 'Reserve', action: 'reserve', enabled: true }),
};
// @ts-expect-error Authentication does not supply a parent run.
createMcpServer({ name: 'wine', version: '1', tools: actionTools, auth });
const widened: import('@agent-inside/core').AgentTools = delegated;
// @ts-expect-error A broad agent catalog may contain a delegate.
bindTools(widened);
// @ts-expect-error An annotation cannot erase the parent run requirement.
createMcpServer({ name: 'wine', version: '1', tools: widened });
