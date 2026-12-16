// Two demo users, one process, no network. The model is scripted.
import assert from 'node:assert/strict';
import { z } from 'zod';
import { mkdtemp, mkdir, rmdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileThreads } from './file-threads.mjs';
import { createToolCatalog } from '@agent-inside/core/tools';
import { tool, ToolKind } from '@agent-inside/core';
import { createAgent, createAgentHandler } from '@agent-inside/core/ai-sdk';
import { workersProvider } from '@agent-inside/core/cloudflare';
import { createAgentClient } from '@agent-inside/core/client';
import { immediateReply, readAgentRequest } from '@agent-inside/core/http';
import { skuProvider } from './support/local-provider.mjs';

const provider = skuProvider('reserve', () => assert.fail('Unexpected generation after approval'));
/** @param {string} message */
const reply = (message) => ({ message });
const selection = createAgentHandler({
  provider: workersProvider({ run: async () => assert.fail('Unexpected inference') }, 'offline'),
  reply,
  schema: z.object({ message: z.string() }),
  tools: {},
  prepare: () => immediateReply({ message: 'Select a shop first.' }),
});

const reservations = new Set();
const reserve = tool({
  kind: ToolKind.Action,
  description: 'Reserve one bottle',
  inputSchema: z.strictObject({ sku: z.literal('red') }),
  approval: 'required',
  preview: ({ sku }) => ({
    revision: String(reservations.size),
    summary: 'Reserve one ' + sku + ' bottle?',
    changes: { reserved: { before: reservations.size, after: reservations.size + 1 } },
  }),
  execute(_, { expectedVersion, idempotencyKey }) {
    // This in-memory check and update run together. Use a conditional write in a database.
    if (reservations.has(idempotencyKey)) return;
    assert.ok(idempotencyKey);
    assert.equal(expectedVersion, String(reservations.size));
    reservations.add(idempotencyKey);
  },
});
const tools = createToolCatalog({
  reserve: {
    tool: reserve,
    permissions: ['booking.write'],
    preview: { permissions: ['booking.view'] },
  },
});

// Demo data. In production load current membership and versions from your server.
const memberships = [
  { shop: 'north', userId: 'leo', permissions: ['booking.view'] },
  { shop: 'north', userId: 'mia', permissions: ['booking.view', 'booking.write'] },
];
const auth = {
  session({ shop, userId }) {
    return {
      scope: [shop, userId],
      async authorize() {
        const member = memberships.find(m => m.shop === shop && m.userId === userId);
        if (!member) return null;
        return { context: {}, permissions: member.permissions, accessVersion: '1', credentialVersion: '1' };
      },
    };
  },
};

// Membership in one shop grants no access to another.
assert.equal(await auth.session({ shop: 'south', userId: 'mia' }).authorize(), null);

// A viewer can explore the change without permission to reserve.
const explore = createAgent({
  tools, auth,
  provider: skuProvider('preview_reserve', ({ changes }) =>
    'Preview only. Reserved bottles: ' + changes.reserved.before + ' → ' + changes.reserved.after),
});
const quote = await explore.run('red', { principal: { shop: 'north', userId: 'leo' } });
assert.equal(quote.text, 'Preview only. Reserved bottles: 0 → 1');
assert.equal(reservations.size, 0);
console.log(quote.text, 'Bookings saved:', reservations.size);

// A staff member now explicitly requests the reservation.
const directory = await mkdtemp(join(tmpdir(), 'approval-'));
const conversations = await fileThreads(directory);
// A private demo directory with one writer. Reject concurrent attempts.
conversations.withLock = async (_, work) => {
  const lock = join(directory, 'busy');
  await mkdir(lock);
  try { return await work(); } finally { await rmdir(lock); }
};
const agent = createAgent({
  provider,
  tools, auth,
  storage: { conversations },
  execution: { interrupts: true, version: 'inventory-v1' },
});

// In a server, derive the principal from the authenticated session on every request.
let shop;
const client = createAgentClient({
  endpoint: 'https://example.test/reserve',
  replySchema: z.strictObject({ message: z.string() }),
  async fetch(url, init) {
    const request = new Request(url, init);
    if (!shop) return selection.handle(request);
    const { message } = await readAgentRequest(request);
    return (await agent.startThread({ principal: { shop, userId: 'mia' } }).run(message)).toResponse();
  },
});

const early = await client.send('red');
assert.equal(early.finishReason, 'completed');
assert.equal(early.meta.usage.totalTokens, 0);
console.log('Without a shop:', early.data.message);

shop = 'north';
const result = await client.send('red');
assert.equal(result.finishReason, 'interrupted');
assert.equal(reservations.size, 0);
assert.deepEqual(result.interrupt.changes.reserved, { before: 0, after: 1 });
console.log(result.interrupt.summary, result.interrupt.changes);

// Simulate an explicit click. The server reloads the scoped thread, never new tool arguments.
const thread = agent.resumeThread(result.meta.threadId, { principal: { shop, userId: 'mia' } });
const confirmed = await thread.resume({ interruptId: result.interrupt.interruptId, approved: true });
assert.equal(confirmed.finishReason, 'completed');
assert.equal(confirmed.text, 'Action completed.');
assert.equal(confirmed.usage.totalTokens, 0);
assert.equal(reservations.size, 1);
console.log(confirmed.text, 'Bookings saved:', reservations.size);
await rm(directory, { recursive: true });
