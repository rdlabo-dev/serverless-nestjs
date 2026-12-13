import { tool, ToolKind, type ToolContext } from '@agent-inside/core/tools';
import { createMcpServer } from '@agent-inside/mcp';
import { z } from 'zod';

type Services = { inventory: { count(wine: string): number } };
const inputSchema = z.strictObject({ wine: z.string() });
const inventory = tool({
  kind: ToolKind.Read,
  description: 'Count bottles',
  permissions: ['inventory.read'],
  inputSchema,
  execute: ({ wine }, { context }: ToolContext<Services>) => context.inventory.count(wine),
});
const propose = tool({ kind: ToolKind.Proposal, description: 'Propose', inputSchema });
const mcp = createMcpServer({ name: 'inventory', version: '1', tools: { inventory, propose } });
declare const request: Request;
declare const context: Services;
const result: Promise<Response> = mcp.handle(request, { context, allowedTools: ['inventory'] });
// @ts-expect-error Inventory services are required.
mcp.handle(request, { context: {}, allowedTools: ['inventory'] });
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
const auth = createAuth({
  resource: 'https://app.example/mcp',
  oauth: { issuer: 'https://issuer.example', verify: async () => null },
  authorize: async () => ({ context, permissions: ['inventory.read'], accessVersion: '1' }),
});
const protectedServer = createMcpServer({ name: 'shop', version: '1', tools: { inventory }, auth });
protectedServer.handle(request);
// @ts-expect-error The authenticator owns the service context and grants.
protectedServer.handle(request, { context, allowedTools: ['inventory'] });
const missing = createAuth({ authorize: async () => ({ context: {}, permissions: [], accessVersion: '1' }) });
// @ts-expect-error Required services cannot be omitted.
createMcpServer({ name: 'shop', version: '1', tools: { inventory }, auth: missing });

declare const storage: import('@agent-inside/auth').TokenStore;
const personal = createAuth({
  resource: 'https://app.example/mcp',
  storage,
  authorize: async () => ({ context, permissions: ['inventory.read'], accessVersion: '1' }),
});
personal.tokens.list({ userId: 'alice', tenantId: 'org', venueId: 'shop' });
