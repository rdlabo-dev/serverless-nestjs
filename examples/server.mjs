import { lookup } from './support/inventory.mjs';
import { createAgent, tool } from '@agent-inside/core/ai-sdk';
import { z } from 'zod';

// Define once. No user, credentials or inventory instance is captured.
const stock = tool(lookup);

// Call once at server initialization.
export function inventoryAgent(provider, storage) {
  return createAgent({ provider, tools: { stock }, storage });
}

// Snapshot the server's own settings before awaiting the body, including non-enumerable ceilings.
function snapshot(value, name) {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value)))
    throw new TypeError('Use a plain ' + name + ' object');
  return Object.fromEntries(Object.getOwnPropertyNames(value).map((key) => [key, value[key]]));
}

// Call after authentication. The server chooses the authorized service,
// billing account and conversation from the session, never the message body.
const bodySchema = z.strictObject({ message: z.string().trim().min(1) });
export async function handleAgent(agent, request, options = {}) {
  return dispatch(agent, request, requestOptions(request, options));
}
async function dispatch(agent, request, runOptions) {
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json')
    return new Response(null, { status: 415 });
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ code: 'invalid_request', message: 'Invalid request.' }, { status: 400 });
  const turn = await agent.run(parsed.data.message, runOptions);
  return turn.toResponse();
}

function requestOptions(request, options) {
  const optionsSnapshot = snapshot(options, 'request options');
  const { threadId, limits, budget } = optionsSnapshot;
  for (const key of Object.keys(optionsSnapshot)) {
    if (!['threadId', 'scope', 'context', 'allowedTools', 'budget', 'limits', 'state', 'save'].includes(key))
      throw new TypeError('Unsupported request option: ' + key);
  }
  const runOptions = {
    threadId,
    signal: request.signal,
    limits: limits === undefined ? undefined : snapshot(limits, 'limits'),
  };
  if ('context' in optionsSnapshot) runOptions.context = optionsSnapshot.context;
  if ('state' in optionsSnapshot || 'save' in optionsSnapshot) throw new TypeError('Use conversation storage');
  if ('allowedTools' in optionsSnapshot) {
    const names = optionsSnapshot.allowedTools;
    if (!Array.isArray(names)) throw new TypeError('Expected allowedTools');
    runOptions.allowedTools = [...names];
  }
  if ('scope' in optionsSnapshot) {
    const scope = optionsSnapshot.scope;
    if (!Array.isArray(scope)) throw new TypeError('Expected scope');
    runOptions.scope = [...scope];
  }
  if (budget !== undefined) runOptions.budget = snapshot(budget, 'budget');
  return runOptions;
}

// One server-owned session object per chat. Serialize ID allocation as well as subsequent saves.
const queues = new WeakMap();
export async function handleInventory(agent, request, user, session) {
  const options = requestOptions(request, {
    scope: [user.tenantId, user.userId],
    context: { inventory: user.inventory },
    allowedTools: user.allowedTools ?? [],
    budget: user.budget,
    limits: user.limits,
  });
  const work = async () => {
    const { threadId } = session;
    const response = await dispatch(agent, request, { ...options, threadId });
    if (response.status === 404 && session.threadId === threadId) delete session.threadId;
    if (response.ok) session.threadId = response.headers.get('X-Thread-Id');
    return response;
  };
  const previous = queues.get(session);
  const pending = previous ? previous.then(work, work) : work();
  queues.set(session, pending);
  const release = () => {
    if (queues.get(session) === pending) queues.delete(session);
  };
  pending.then(release, release);
  return pending;
}
