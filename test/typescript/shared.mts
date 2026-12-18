import {
  createAgent,
  tool,
  formatToolError,
  formatReply,
  type ChatRead,
  type Provider,
  type ToolContext,
} from '@agent-inside/core';
import { createAuth, type TokenStore } from '@agent-inside/auth';
import { replyTools } from '@agent-inside/core/structured';
import { createToolCatalog, definePermissions, ToolKind } from '@agent-inside/core';
import { guardReads } from '@agent-inside/core/tools';
import { createMcpServer, type AuthenticatedMcpServerOptions } from '@agent-inside/mcp';
import { z } from 'zod';

declare const storage: TokenStore;
const permissions = definePermissions({ Read: 'inventory.read' });
export const tools = createToolCatalog({
  inventory: {
    permissions: ['inventory.read'],
    tool: tool({
      kind: ToolKind.Read,
      description: 'Look up stock',
      inputSchema: z.object({ sku: z.string() }),
      execute: ({ sku }, { context }: ToolContext<{ count: number }>) => ({ sku, count: context.count }),
    }),
  },
});
async function authorize() {
  return {
    context: { count: 12 },
    permissions: ['inventory.read'] as const,
    accessVersion: '1',
  };
}
const auth = createAuth({ permissions, authorize, resource: 'https://example.com/mcp', storage });
const options = { name: 'inventory', version: '1', tools, auth } satisfies AuthenticatedMcpServerOptions<typeof tools>;
export const mcp = createMcpServer(options);

declare const provider: Provider;
export const agent = createAgent({ model: provider, tools, auth });

type Context = { count: number };
type Reply = { message: string };
export const stock = formatReply(tools.inventory, value => ({ message: String(value.count) }));
export const chatTools = { inventory: stock, local: stock } as const satisfies Record<string, ChatRead<Context, Reply>>;
export const chat = {
  tools: chatTools,
  onToolError: formatToolError<Context, Reply>({ inventory: () => ({ message: 'Unavailable' }) }),
};
// @ts-expect-error Only explicitly shared entries exist.
void tools.local;
// @ts-expect-error A business record needs a chat formatter.
tools.inventory satisfies ChatRead<Context, Reply>;
createMcpServer({ name: 'inventory', version: '1', tools: { inventory: stock.source } }).handle(
  new Request('https://example.com'),
  // @ts-expect-error Formatting does not remove the underlying permission requirement.
  { context: { count: 1 }, allowedTools: ['inventory'] },
);

// A consumer can publish a typed wrapper without naming private Core modules.
export const checked = guardReads(
  {
    fields: { shop: z.string() },
    check() {
      return undefined;
    },
  },
  tools,
);
export const replies = replyTools();
export const guarded = guardReads(
  {
    fields: { shop: z.string() },
    check({ shop }) {
      return shop || undefined;
    },
  },
  tools,
);
const definition = { description: 'Inventory', inputSchema: z.object({ sku: z.string() }) };
export const read = tool({ ...definition, kind: ToolKind.Read, execute: ({ sku }) => sku });
export const write = tool({
  ...definition,
  kind: ToolKind.Action,
  approval: 'not_required',
  execute: () => true,
});
export const proposal = tool({ ...definition, kind: ToolKind.Proposal });
// @ts-expect-error Catalog entries are fixed at registration.
tools.inventory = stock.source;

import { asTool, type ReadAgent, type ActionAgent } from '@agent-inside/core';
import { bindTools } from '@agent-inside/core/tools';
declare const child: ReadAgent<'stock'>;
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
  reserve: asTool(writer, { description: 'Reserve', action: 'reserve', permissions: ['inventory.read'] }),
};
// @ts-expect-error Authentication does not supply a parent run.
createMcpServer({ name: 'wine', version: '1', tools: actionTools, auth });
const widened: import('@agent-inside/core').AgentTools = delegated;
// @ts-expect-error A broad agent catalog may contain a delegate.
bindTools(widened);
// @ts-expect-error An annotation cannot erase the parent run requirement.
createMcpServer({ name: 'wine', version: '1', tools: widened });
