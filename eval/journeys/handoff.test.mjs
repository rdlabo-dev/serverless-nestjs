import assert from 'node:assert/strict';
import test from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createAgent, authorizedTools } from '@agent-inside/core';
import { createAuth } from '@agent-inside/auth';
import { createToolCatalog } from '@agent-inside/core';
import { createMcpServer } from '@agent-inside/mcp';
import { lockedStore } from '../../sdk/typescript/core/test/action-fixture.mjs';
import { fixture } from '../effect-fixture.mjs';
import { replay } from '../replay.mjs';

const args = { guests: 4 };
const principal = { userId: 'member', tenantId: 'shop', scopeId: 'booking' };

async function setup(t) {
  const { state, update, quote } = fixture('update');
  const tools = createToolCatalog({
    update: { tool: update, scopes: ['write'], preview: { enabled: true, scopes: ['view'] } },
  });
  let approval;
  const actor = { ...principal };
  const session = { context: {}, scopes: ['view', 'write'], accessVersion: '1' };
  const server = createMcpServer({
    name: 'shop',
    version: '1',
    tools,
    auth: {
      async authenticate() {
        return {
          ...session,
          consumeApproval(name, input, preview) {
            if (!isDeepStrictEqual(approval, { ...actor, name, input, preview })) return;
            approval = undefined;
            return 'business-key';
          },
        };
      },
    },
  });
  const client = new Client({ name: 'app', version: '1' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });
  t.after(() => client.close());
  await client.connect(
    new StreamableHTTPClientTransport(new URL('https://shop.example/mcp'), {
      fetch: (url, init) => server.handle(new Request(url, init)),
    }),
  );
  async function call(name, input = args) {
    const response = await client.callTool({ name, arguments: input });
    assert.doesNotMatch(JSON.stringify(response), /internal-|business-key/);
    return response.structuredContent;
  }
  function confirm(display) {
    // The app rebuilds and compares the display before accepting the UI decision.
    const current = quote(args);
    const { revision, ...publicFields } = current;
    assert.deepEqual(display.changes, publicFields.changes);
    assert.deepEqual(display.warnings, publicFields.warnings);
    assert.equal(display.summary, publicFields.summary);
    approval = { ...actor, name: 'update', input: args, preview: current };
  }
  return { state, tools, session, actor, call, confirm };
}

test('a chat approval cannot be consumed by MCP or reused after UI confirmation', async t => {
  const { state, tools, session, call } = await setup(t);
  const options = {
    model: replay({ next: () => ({ name: 'update', args }) }, true),
    tools,
    auth: createAuth({ authorize: async () => session }),
    storage: { conversations: lockedStore() },
    execution: { interrupts: true, version: '1' },
  };
  const thread = createAgent({ model: options.model, tools: authorizedTools(options.auth, tools) })
    .threads(options.storage, options.execution)
    .startThread({ principal });
  const { interrupt } = await thread.run('予約を4人に変更して。');
  assert.equal(interrupt.changes.guests.after, 4);
  assert.equal((await call('update')).status, 'confirmation_required');
  assert.equal(state.attempts, 0);
  const decision = { interruptId: interrupt.interruptId, approved: true };
  assert.equal((await thread.resume(decision)).finishReason, 'completed');
  await thread.resume(decision);
  assert.equal(state.attempts, 1);
  assert.equal(state.writes[0].guests, 4);
});

for (const stale of [false, true]) {
  test('MCP quote and app confirmation with ' + (stale ? 'changed' : 'matching') + ' terms', async t => {
    const { state, actor, call, confirm } = await setup(t);
    const display = await call('preview_update');
    assert.equal(state.attempts, 0);
    confirm(display);
    for (const field of ['tenantId', 'userId', 'scopeId']) {
      actor[field] = 'other';
      assert.equal((await call('update')).status, 'confirmation_required');
      assert.equal(state.attempts, 0);
      actor[field] = principal[field];
    }
    assert.equal((await call('update', { guests: 3 })).status, 'confirmation_required');
    assert.equal(state.attempts, 0);
    if (stale) state.price++;
    const result = await call('update');
    assert.equal(result.status, stale ? 'confirmation_required' : 'completed');
    assert.equal((await call('update')).status, 'confirmation_required');
    assert.equal(state.attempts, stale ? 0 : 1);
    assert.equal(state.writes.length, state.attempts);
  });
}
