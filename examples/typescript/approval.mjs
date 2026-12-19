// One signed-in guest, one booking, no network. The model is scripted.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rmdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { ToolKind, tool, tokenIssueScope } from '@agent-inside/core';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';

import { createAgentClient } from '@agent-inside/core/client';
import { readAgentRequest } from '@agent-inside/core';
import { createMcpServer } from '@agent-inside/mcp';
import { fileThreads } from './file-threads.mjs';
import { connect, localAuth, principal } from './support/local-auth.mjs';
import { offlineProvider } from './support/local-provider.mjs';

function total(guests) {
  return 3500 + 4000 * guests;
}
const inputSchema = z.strictObject({ guests: z.int().min(1).max(6) });
const update = tool({
  enabled: ctx => ctx.canChange,
  kind: ToolKind.Action,
  description: 'Change the party size of the selected booking',
  inputSchema,
  approval: 'required',
  preview({ guests }, { context }) {
    const current = context.current();
    return {
      revision: String(current.version),
      summary: 'Change booking A for December 24?',
      changes: {
        guests: { before: current.guests, after: guests },
        totalJPY: { before: total(current.guests), after: total(guests) },
      },
    };
  },
  execute({ guests }, { context, expectedVersion, idempotencyKey }) {
    assert.ok(expectedVersion && idempotencyKey);
    return context.change(guests, expectedVersion, idempotencyKey);
  },
});
const tools = {
  quote: tool({
    kind: ToolKind.Read,
    description: 'Estimate the booking total',
    enabled: ctx => ctx.canView,
    inputSchema,
    execute: ({ guests }) => ({ totalJPY: total(guests) }),
  }),
  update,
};

const directory = await mkdtemp(join(tmpdir(), 'approval-'));
const database = join(directory, 'booking.db');
const db = new DatabaseSync(database);
// Each row is both a version of this booking and its receipt.
db.exec(`CREATE TABLE booking (version INTEGER PRIMARY KEY, guests INTEGER, receipt TEXT UNIQUE);
         INSERT INTO booking VALUES (1, 2, NULL)`);
function current() {
  return db.prepare('SELECT version, guests FROM booking ORDER BY version DESC LIMIT 1').get();
}
function change(guests, expectedVersion, key) {
  const result = db
    .prepare(
      `INSERT INTO booking
    SELECT version + 1, ?, ? FROM booking
    WHERE version = ? AND version = (SELECT MAX(version) FROM booking)
    ON CONFLICT(receipt) DO NOTHING`,
    )
    .run(guests, key, expectedVersion);
  if (!result.changes && !db.prepare('SELECT 1 FROM booking WHERE receipt = ? AND guests = ?').get(key, guests))
    return { status: 'version_conflict' };
  return { guests };
}

const owner = { scope: [principal.tenantId, principal.userId] };
const context = { current, change, canChange: true, canView: true };
const Scope = { View: 'booking.view', Change: 'booking.change' };
const auth = localAuth(
  async ({ tenantId, userId, scopeId }) => {
    if (tenantId !== principal.tenantId || userId !== principal.userId || scopeId !== null) return null;
    return {
      context,
      scopes: [Scope.View, Scope.Change, tokenIssueScope],
      accessVersion: '1',
    };
  },
  (context, scopes) => ({
    ...context,
    canChange: context.canChange && scopes.includes(Scope.Change),
    canView: context.canView && scopes.includes(Scope.View),
  }),
);

// The external assistant only gets a quote, even though the guest can edit in the app.
async function quote() {
  const mcp = createMcpServer({ name: 'restaurant', version: '1', tools, auth });
  const client = await connect(mcp, auth, [Scope.View]);
  try {
    const { tools: visible } = await client.listTools();
    assert.equal(visible.length, 1);
    const [quote] = visible;
    assert.equal(quote.annotations.readOnlyHint, true);
    const args = { guests: 4 };
    const result = await client.callTool({ name: quote.name, arguments: args });
    assert.equal(result.structuredContent.totalJPY, 19500);
    await assert.rejects(client.callTool({ name: 'update', arguments: args }), { code: -32602 });
    assert.equal(current().version, 1);
    console.log('MCP quote for four: ¥19,500. Booking still for two.');
  } finally {
    await client.close();
  }
}

async function openAgent() {
  const conversations = await fileThreads(directory);
  // Reject concurrent attempts in this private, single-writer demo.
  conversations.withLock = async (_, work) => {
    const lock = join(directory, 'busy');
    await mkdir(lock);
    try {
      return await work();
    } finally {
      await rmdir(lock);
    }
  };
  return createAgent({
    model: aiSdk(
      offlineProvider('update', () => ({
        type: 'tool-call',
        toolCallId: crypto.randomUUID(),
        toolName: 'update',
        input: '{"guests":3}',
      })),
    ),
    tools,
  }).threads({ conversations }, { version: 'booking-v1' });
}

async function requestChange() {
  const agent = await openAgent();
  let selected = false;
  const client = createAgentClient({
    endpoint: 'https://example.test/booking',
    replySchema: z.strictObject({ message: z.string() }),
    async fetch(url, init) {
      const request = new Request(url, init);
      const input = await readAgentRequest(request);
      if (input instanceof Response) return input;
      const { message } = input;
      if (!selected)
        return Response.json(
          { data: { message: 'Select a booking first.' }, meta: { threadId: null, usage: { totalTokens: 0 } } },
          { headers: { 'cache-control': 'no-store' } },
        );
      return (await agent.startThread(owner).run(message, { context })).toResponse();
    },
  });
  const early = await client.send('Change it to three.');
  assert.equal(early.meta.usage.totalTokens, 0);
  assert.equal(early.data.message, 'Select a booking first.');
  selected = true;
  const result = await client.send('Change booking A to three.');
  assert.equal(result.finishReason, 'interrupted');
  assert.deepEqual(result.interrupt.changes, {
    guests: { before: 2, after: 3 },
    totalJPY: { before: 11500, after: 15500 },
  });
  assert.equal(current().version, 1);
  console.log(result.interrupt.summary, result.interrupt.changes);
  return result;
}

try {
  await quote();
  const { meta, interrupt } = await requestChange();
  // Simulate a click and a retry after a lost response. Load a fresh agent each time.
  for (let attempt = 0; attempt < 2; attempt++) {
    db.close();
    db.open();
    const agent = await openAgent();
    const thread = agent.resumeThread(meta.threadId, owner);
    const confirmed = await thread.resume({ interruptId: interrupt.interruptId, approved: true }, { context });
    assert.equal(confirmed.finishReason, 'completed');
    assert.equal(confirmed.usage.totalTokens, 0);
    assert.equal(current().version, 2);
    assert.equal(current().guests, 3);
  }
  assert.equal(db.prepare('SELECT COUNT(receipt) AS saved FROM booking').get().saved, 1);
  console.log('Approval retried. One change saved for three guests.');
} finally {
  if (db.isOpen) db.close();
  await rm(directory, { recursive: true, force: true });
}
