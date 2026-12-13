import { createAgent, tool, ToolKind } from '@agent-inside/core';
import { z } from 'zod';

// Define once. No user, credentials or inventory instance is captured.
const stock = tool({
  kind: ToolKind.Read,
  description: 'Read the current bottle count for a SKU.',
  inputSchema: z.strictObject({ sku: z.string() }),
  execute: ({ sku }, { context }) => context.inventory.count(sku),
});

// Call once at server initialization.
export function inventoryAgent(provider, storage) {
  return createAgent({ provider, tools: { stock }, storage });
}

// Call after authentication. The server chooses the authorized service,
// billing account and conversation from the session, never the message body.
const bodySchema = z.strictObject({ message: z.string().trim().min(1) });
export async function handleAgent(agent, request, options = {}) {
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json')
    return new Response(null, { status: 415 });
  const runOptions = { threadId: options.threadId, signal: request.signal };
  if ('context' in options) runOptions.context = options.context;
  if ('state' in options || 'save' in options) throw new TypeError('Use conversation storage');
  if ('allowedTools' in options) {
    const names = options.allowedTools;
    if (!Array.isArray(names)) throw new TypeError('Expected allowedTools');
    runOptions.allowedTools = [...names];
  }
  if ('scope' in options) {
    const scope = options.scope;
    if (!Array.isArray(scope)) throw new TypeError('Expected scope');
    runOptions.scope = [...scope];
  }
  const { budget } = options;
  if (budget !== undefined) {
    const { accountId, limitTokens, monthlyTokens, usedTokens, maxTurnTokens, holdTtlMs, store, now } = budget;
    runOptions.budget = { accountId, limitTokens, monthlyTokens, usedTokens, maxTurnTokens, holdTtlMs, store, now };
  }
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ code: 'invalid_request', message: 'Invalid request.' }, { status: 400 });
  const turn = await agent.run(parsed.data.message, runOptions);
  return turn.toResponse();
}

export async function handleInventory(agent, request, user, session) {
  const { threadId } = session;
  const response = await handleAgent(agent, request, {
    scope: [user.tenantId, user.userId],
    threadId,
    context: { inventory: user.inventory },
    allowedTools: user.allowedTools ?? [],
    budget: user.budget,
  });
  if (response.status === 404 && session.threadId === threadId) delete session.threadId;
  if (response.ok) session.threadId = response.headers.get('X-Thread-Id');
  return response;
}
