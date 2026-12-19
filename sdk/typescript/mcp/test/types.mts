import { createAgent, type Provider, type Tools, tool, ToolKind, type ToolContext } from '@agent-inside/core';
import { createMcpServer } from '@agent-inside/mcp';
import { z } from 'zod';

type Services = { inventory: { count(wine: string): number } };
const inputSchema = z.strictObject({ wine: z.string() });
const Permission = { InventoryRead: 'inventory.read' } as const;

const stock = tool({
  enabled: true,
  kind: ToolKind.Read,
  title: 'Stock',
  description: 'Count bottles',
  inputSchema,
  execute: ({ wine }, { context }: ToolContext<Services>) => context.inventory.count(wine),
});
const { inventory } = { inventory: stock };
const propose = tool({ enabled: true, kind: ToolKind.Proposal, description: 'Propose', inputSchema });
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
const extraAccess = { context, allowedTools: ['inventory'] };
// @ts-expect-error Only the active access contract is accepted through variables.
mcp.handle(request, extraAccess);
mcp.handle(request, { context }) satisfies Promise<Response>;
// @ts-expect-error OAuth grants must be resolved before calling the server.
mcp.handle(request, { context, scopes: [Permission.InventoryRead] });

// @ts-expect-error Omit optional metadata instead of sending null.
createMcpServer({ name: 'shop', version: '1', tools: { inventory }, title: null });
const inventoryOnly = createMcpServer({ name: 'inventory', version: '1', tools: { inventory } });

inventoryOnly.handle(request, { context });

inventoryOnly.handle(request, {
  context,
  async consumeApproval(name, input, preview) {
    [name, input, preview.revision] satisfies [string, unknown, string];
    return undefined;
  },
});
// @ts-expect-error Inventory services are required.
mcp.handle(request, { context: {} });
// @ts-expect-error Even a known name cannot override availability.
mcp.handle(request, { context, allowedTools: ['propose'] });

// @ts-expect-error Unbound SDK-style handlers are not portable operations.
createMcpServer({ name: 'inventory', version: '1', tools: { raw: { inputSchema, execute: () => 1 } } });

import { bindTools } from '@agent-inside/core/tools';
const price = tool({
  enabled: true,
  kind: ToolKind.Read,
  description: 'Price',
  inputSchema,
  execute: ({ wine }, { context }: ToolContext<{ prices: Record<string, number> }>) => context.prices[wine],
});
const tools = { inventory, price };
const combined = createMcpServer({ name: 'shop', version: '1', tools });
const services = { ...context, prices: { red: 2 } };
combined.handle(request, { context: services });
// @ts-expect-error The price service is required as well.
combined.handle(request, { context });
const [first] = bindTools(tools);
first.execute({}, { context: services });
// @ts-expect-error The adapter also needs both services.
first.execute({}, { context });

import { createAuth } from '@agent-inside/auth';

const resource = createAuth({
  resource: 'https://app.example/mcp',
  oauth: { issuer: 'https://issuer.example', verify: async () => null },
  authorize: async () => ({ context, scopes: [Permission.InventoryRead], accessVersion: '1' }),
});
import type { AuthenticatedMcpServerOptions } from '@agent-inside/mcp';
const auth = {
  async authenticate(request: Request) {
    const grant = await resource.authenticate(request);
    if (grant instanceof Response) return grant;
    if (!grant.scopes.includes('inventory.read')) return new Response(null, { status: 403 });
    return { context: grant.context, accessVersion: grant.accessVersion };
  },
};
const protectedTools = { inventory };
const configured = {
  name: 'shop',
  version: '1',
  tools: protectedTools,
  auth,
} satisfies AuthenticatedMcpServerOptions<typeof protectedTools>;
const protectedServer = createMcpServer(configured);
// @ts-expect-error ResourceAuth returns raw OAuth scopes that the host must apply first.
createMcpServer({ ...configured, auth: resource });
declare const mixedAccess:
  { context: Services; scopes: readonly string[] } | { context: Services; consumeApproval: null };
// @ts-expect-error Every member of the access union must be ready for dispatch.
mcp.handle(request, mixedAccess);
// @ts-expect-error Authentication requires a credential verifier.
createAuth({ authorize: async () => ({ context, scopes: [], accessVersion: '1' }) });

protectedServer.handle(request);
// @ts-expect-error Bearer approval callbacks must come from the authenticated grant.
protectedServer.handle(request, { consumeApproval: async () => 'key' });
// @ts-expect-error The authenticator owns the service context and grants.
protectedServer.handle(request, { context });
const missing = createAuth({
  resource: 'https://app.example/mcp',
  oauth: { issuer: 'https://issuer.example', verify: async () => null },
  authorize: async () => ({ context: {}, scopes: [], accessVersion: '1' }),
});
// @ts-expect-error Required services cannot be omitted.
createMcpServer({ name: 'shop', version: '1', tools: { inventory }, auth: missing });

declare const storage: import('@agent-inside/auth').TokenStore;
const personal = createAuth({
  resource: 'https://app.example/mcp',
  storage,
  authorize: async () => ({ context, scopes: [Permission.InventoryRead], accessVersion: '1' }),
});
personal.tokens.list({ userId: 'alice', tenantId: 'org', scopeId: 'shop' });

// @ts-expect-error The server accepts the original tools directly.
createMcpServer({ name: 'shop', version: '1', catalog: {} });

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
agent.run('stock', { context: staff });
server.handle(request, { context: staff });
// @ts-expect-error The model and MCP use the same host context.
agent.run('stock', { context });
// @ts-expect-error The server needs the same staff context.
server.handle(request, { context });
// @ts-expect-error Chat rejects legacy grant lists too.
agent.run('stock', { context: staff, allowedTools: ['wines'] });
// @ts-expect-error Server annotations retain exact tool names.
createMcpServer({ name: 'shop', version: '1', tools: shared, annotations: { wine: {} } });
// @ts-expect-error A different host cannot supply this tool's required services.
shared satisfies Tools<Services>;
// @ts-expect-error Availability must be synchronous.
tool({ kind: ToolKind.Read, description: 'Invalid', inputSchema, enabled: async () => true, execute: () => 1 });
