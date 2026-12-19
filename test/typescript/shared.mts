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
