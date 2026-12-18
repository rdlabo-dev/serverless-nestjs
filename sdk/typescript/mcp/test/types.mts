import {
  createAgent,
  type Provider,
  type Tools,
  tool,
  createToolCatalog,
  definePermissions,
  ToolKind,
  type ToolContext,
} from '@agent-inside/core';
import { createMcpServer } from '@agent-inside/mcp';
import { z } from 'zod';

type Services = { inventory: { count(wine: string): number } };
const inputSchema = z.strictObject({ wine: z.string() });
const Permission = { InventoryRead: 'inventory.read' } as const;
const permissions = definePermissions(Permission);
const draft = tool({ kind: ToolKind.Proposal, description: 'Draft', inputSchema });
createToolCatalog({
  // @ts-expect-error Misspelled application permission.
  draft: { tool: draft, permissions: ['inventory.raed' satisfies typeof Permission.InventoryRead] },
});
// @ts-expect-error Protected tools require permissions.
createToolCatalog({ draft: { tool: draft } });
// @ts-expect-error Empty permission lists cannot grant access.
createToolCatalog({ draft: { tool: draft, permissions: [] } });
const stock = tool({
  kind: ToolKind.Read,
  title: 'Stock',
  description: 'Count bottles',
  inputSchema,
  execute: ({ wine }, { context }: ToolContext<Services>) => context.inventory.count(wine),
});
const { inventory } = createToolCatalog({ inventory: { tool: stock, permissions: [Permission.InventoryRead] } });
const propose = tool({ kind: ToolKind.Proposal, description: 'Propose', inputSchema });
const mcp = createMcpServer({
  name: 'inventory',
  version: '1',
  pageSize: 20,
  title: 'Wine shop',
  description: 'Manage inventory',
  websiteUrl: 'https://shop.example/',
  icons: [{ src: 'https://shop.example/shop.png', theme: 'light' }],
  tools: { inventory, propose },
  annotations: {
    inventory: { icons: [{ src: 'https://shop.example/wine.png' }], _meta: { 'shop.example/category': 'wine' } },
  },
});
declare const request: Request;
declare const context: Services;
mcp.handle(request, { context, allowedTools: ['propose'] }) satisfies Promise<Response>;
mcp.handle(request, { context, permissions: [Permission.InventoryRead] });
// @ts-expect-error A tool name cannot substitute for its permission.
mcp.handle(request, { context, allowedTools: ['inventory'] });
// @ts-expect-error Omit optional metadata instead of sending null.
createMcpServer({ name: 'shop', version: '1', tools: { inventory }, title: null });
const inventoryOnly = createMcpServer({ name: 'inventory', version: '1', tools: { inventory } });
// @ts-expect-error A protected catalog requires grants even when no operations are granted.
inventoryOnly.handle(request, { context, allowedTools: [] });
inventoryOnly.handle(request, { context, permissions: [] });
inventoryOnly.handle(request, {
  context,
  permissions: [Permission.InventoryRead],
  async consumeApproval(name, input, preview) {
    [name, input, preview.revision] satisfies [string, unknown, string];
    return undefined;
  },
});
// @ts-expect-error Inventory services are required.
mcp.handle(request, { context: {}, allowedTools: ['propose'] });
// @ts-expect-error Only registered names can be granted.
mcp.handle(request, { context, allowedTools: ['delete'] });
// @ts-expect-error An explicit grant list is mandatory.
mcp.handle(request, { context });
// @ts-expect-error Unbound SDK-style handlers are not portable operations.
createMcpServer({ name: 'inventory', version: '1', tools: { raw: { inputSchema, execute: () => 1 } } });

import { bindTools } from '@agent-inside/core/tools';
const price = tool({
  kind: ToolKind.Read,
  description: 'Price',
  inputSchema,
  execute: ({ wine }, { context }: ToolContext<{ prices: Record<string, number> }>) => context.prices[wine],
});
const tools = { inventory, price };
const combined = createMcpServer({ name: 'shop', version: '1', tools });
const services = { ...context, prices: { red: 2 } };
combined.handle(request, { context: services, allowedTools: ['price'] });
// @ts-expect-error The price service is required as well.
combined.handle(request, { context, allowedTools: ['price'] });
// @ts-expect-error Names cannot widen to string.
combined.handle(request, { context: services, allowedTools: ['unknown'] });
const [first] = bindTools(tools);
first.execute({}, { context: services });
// @ts-expect-error The adapter also needs both services.
first.execute({}, { context });

import { createAuth } from '@agent-inside/auth';
const fromDatabase: string[] = ['inventory.read', 'other'];
fromDatabase.filter(permissions.isPermission) satisfies 'inventory.read'[];
createAuth({
  permissions,
  // @ts-expect-error The application's permission catalog owns the allowed grant names.
  authorize: async () => ({ context, permissions: ['inventory.raed'], accessVersion: '1' }),
});
const auth = createAuth({
  permissions,
  resource: 'https://app.example/mcp',
  oauth: { issuer: 'https://issuer.example', verify: async () => null },
  authorize: async () => ({ context, permissions: [Permission.InventoryRead], accessVersion: '1' }),
});
import type { AuthenticatedMcpServerOptions } from '@agent-inside/mcp';
const protectedTools = { inventory };
const configured = {
  name: 'shop',
  version: '1',
  tools: protectedTools,
  auth,
} satisfies AuthenticatedMcpServerOptions<typeof protectedTools>;
const protectedServer = createMcpServer(configured);
const local = createAuth({ authorize: async () => ({ context, permissions: [], accessVersion: '1' }) });
// @ts-expect-error Only credential-verifying auth may handle external requests.
createMcpServer({ ...configured, auth: local });
// @ts-expect-error All tools must declare requirements for authenticated MCP.
createMcpServer({ ...configured, tools: { propose } });
protectedServer.handle(request);
// @ts-expect-error Bearer approval callbacks must come from the authenticated grant.
protectedServer.handle(request, { consumeApproval: async () => 'key' });
// @ts-expect-error The authenticator owns the service context and grants.
protectedServer.handle(request, { context, allowedTools: ['inventory'] });
const missing = createAuth({
  resource: 'https://app.example/mcp',
  oauth: { issuer: 'https://issuer.example', verify: async () => null },
  authorize: async () => ({ context: {}, permissions: [], accessVersion: '1' }),
});
// @ts-expect-error Required services cannot be omitted.
createMcpServer({ name: 'shop', version: '1', tools: { inventory }, auth: missing });

declare const storage: import('@agent-inside/auth').TokenStore;
const personal = createAuth({
  resource: 'https://app.example/mcp',
  storage,
  authorize: async () => ({ context, permissions: [Permission.InventoryRead], accessVersion: '1' }),
});
personal.tokens.list({ userId: 'alice', tenantId: 'org', scopeId: 'shop' });

const entries = { lookup: { tool: stock, permissions: ['read'] } } as const;
const catalog = createToolCatalog<typeof entries, Services>(entries, {
  visible: () => true,
  async authorize() {},
});
const catalogMcp = createMcpServer({ name: 'shop', version: '1', catalog });
catalogMcp.handle(request, context);
// @ts-expect-error Catalog requires trusted business services.
catalogMcp.handle(request, {});
// @ts-expect-error The catalog computes the permitted names.
catalogMcp.handle(request, context, ['lookup']);

// One context for chat and MCP, preserving the map keys and transformed input.
type Staff = { member: { canRead: boolean }; shop: string };
const shared = {
  wines: tool({
    kind: ToolKind.Read,
    description: 'Count bottles',
    enabled: ({ member }) => member.canRead,
    inputSchema: z.object({ qty: z.string().transform(Number) }),
    execute: ({ qty }, { context }) => context.shop + qty.toFixed(),
  }),
} satisfies Tools<Staff>;
declare const model: Provider;
declare const staff: Staff;
const agent = createAgent({ model, tools: shared });
const server = createMcpServer({ name: 'shop', version: '1', tools: shared });
agent.run('stock', { context: staff, allowedTools: ['wines'] });
server.handle(request, { context: staff, allowedTools: ['wines'] });
// @ts-expect-error The model and MCP use the same host context.
agent.run('stock', { context });
// @ts-expect-error The server needs the same staff context.
server.handle(request, { context, allowedTools: ['wines'] });
// @ts-expect-error Tool names remain literal.
agent.run('stock', { context: staff, allowedTools: ['wine'] });
// @ts-expect-error Server annotations retain exact tool names.
createMcpServer({ name: 'shop', version: '1', tools: shared, annotations: { wine: {} } });
// @ts-expect-error A different host cannot supply this tool's required services.
shared satisfies Tools<Services>;
// @ts-expect-error Availability must be synchronous.
tool({ kind: ToolKind.Read, description: 'Invalid', inputSchema, enabled: async () => true, execute: () => 1 });
