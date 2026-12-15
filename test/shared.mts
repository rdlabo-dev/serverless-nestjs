import { createAgent, defineReads, formatReply, type Provider, type ToolContext } from '@agent-inside/core';
import { createAuth, type TokenStore } from '@agent-inside/auth';
import { defineTool, defineTerminalTool, replyTools } from '@agent-inside/core/structured';
import { guardReads, definePermissions, ToolKind } from '@agent-inside/core/tools';
import { createMcpServer, type AuthenticatedMcpServerOptions } from '@agent-inside/mcp';
import { z } from 'zod';

declare const storage: TokenStore;
const permissions = definePermissions({ Read: 'inventory.read' });
export const tools = {
  inventory: permissions.tool({
    kind: ToolKind.Read,
    permissions: ['inventory.read'],
    description: 'Look up stock',
    inputSchema: z.object({ sku: z.string() }),
    execute: ({ sku }, { context }: ToolContext<{ count: number }>) => ({ sku, count: context.count }),
  }),
};
const authorize = async () => ({
  context: { count: 12 },
  permissions: ['inventory.read'] as const,
  accessVersion: '1',
});
const auth = createAuth({ permissions, authorize, resource: 'https://example.com/mcp', storage });
const options = { name: 'inventory', version: '1', tools, auth } satisfies AuthenticatedMcpServerOptions<typeof tools>;
export const mcp = createMcpServer(options);

declare const provider: Provider;
export const agent = createAgent({ provider, tools, auth });

export const register = defineReads<{ count: number }, { message: string }>();
export const stock = formatReply(tools.inventory, value => ({ message: String(value.count) }));
export const catalog = register({
  inventory: { tool: stock, shared: true },
  local: { tool: stock },
});
createMcpServer({ ...options, tools: catalog.shared });
// @ts-expect-error Only explicitly shared entries exist.
catalog.shared.local;
// @ts-expect-error A business record needs a chat formatter.
register({ inventory: { tool: tools.inventory } });
// @ts-expect-error Formatting does not remove the underlying permission requirement.
createMcpServer({ name: 'inventory', version: '1', tools: catalog.shared }).handle(new Request('https://example.com'), { context: { count: 1 }, allowedTools: ['inventory'] });

// A consumer can publish a typed wrapper without naming private Core modules.
export const checked = guardReads({ fields: { shop: z.string() }, check() { return undefined; } }, tools);
export const terminal = defineTerminalTool('stock', 'Inventory', z.object({ sku: z.string() }), ({ sku }) => ({ message: sku }));
export const replies = replyTools();

export const chat = catalog.chat;
export const chatTools = chat.tools;
export const guarded = register({
  inventory: { tool: stock, shared: true, guard: { fields: { shop: z.string() }, check({ shop }) { return shop || undefined; } } },
});
const definition = { name: 'inventory', description: 'Inventory', inputSchema: z.object({ sku: z.string() }) };
export const read = defineTool({ ...definition, execute: ({ sku }) => sku });
export const write = defineTool({ ...definition, kind: ToolKind.Action, approve: () => true, execute: () => true });
export const proposal = defineTool({ ...definition, kind: ToolKind.Proposal });
// @ts-expect-error Catalog entries are fixed at registration.
chatTools.inventory = chatTools.local;
