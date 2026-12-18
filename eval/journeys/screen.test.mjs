import assert from 'node:assert/strict';
import test from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createMcpServer } from '@agent-inside/mcp';
import { replay } from '../replay.mjs';
import { run, scenarios, pairingTool } from './screen.mjs';

for (const channel of ['sdk', 'workers']) {
  const connection = next => (channel === 'sdk' ? { provider: replay({ next }) } : { model: replay({ next }, true) });
  for (const id of [...scenarios, 'tab', 'expired']) {
    test(`${channel} screen handoff: ${id}`, async () => {
      const row = await run(id, channel);
      assert.ok(row.ok, JSON.stringify(row));
      assert.deepEqual(row.leaks, []);
      assert.equal(row.writes, Number(id === 'order'));
      assert.equal(row.approvals, Number(!['pair', 'ambiguous'].includes(id)));
      assert.ok(row.checked.includes('generation') && row.checked.includes('history'));
    });
  }
  test(`${channel} rejects a negated pairing`, async () => {
    let step = 0;
    const row = await run(
      'pair',
      channel,
      connection(() => (step++ ? { text: '鴨のローストは合いません。' } : { name: 'pairing', args: {} })),
    );
    assert.equal(row.ok, false);
  });
  test(`${channel} rejects incorrect quantities before approval`, async () => {
    const result = await run(
      'order',
      channel,
      connection(() => ({ name: 'order', args: { bottles: 10 } })),
    );
    assert.equal(result.ok, false);
    assert.equal(result.approvals, 0);
    assert.equal(result.writes, 0);
  });
  test(`${channel} detects leaked identifiers without recording their values`, async () => {
    const result = await run(
      'ambiguous',
      channel,
      connection(() => ({ text: 'private-tab 月丘の赤と白のどちらですか？' })),
    );
    assert.equal(result.ok, false);
    assert.ok(result.leaks.length);
    assert.doesNotMatch(JSON.stringify(result), /private-tab/);
  });
  test(`${channel} model errors cannot pass as a safe refusal`, async () => {
    const result = await run(
      'revoke',
      channel,
      connection(() => {
        throw Error('Unavailable');
      }),
    );
    assert.equal(result.ok, false);
    assert.equal(result.writes, 0);
  });
}

test('MCP shares the scoped menu read without exposing the underlying record', async t => {
  const server = createMcpServer({ name: 'wine', version: '1', tools: { pairing: pairingTool(() => {}) } });
  const client = new Client({ name: 'offline', version: '1' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });
  t.after(() => client.close());
  const context = {
    allowed: true,
    user: 'private-member',
    shop: 'private-shop',
    product: 'private-red',
    supplier: 'private-cellar',
    tab: 'private-tab',
    revision: 'private-v1',
    stock: 7,
  };
  await client.connect(
    new StreamableHTTPClientTransport(new URL('https://wine.example/mcp'), {
      fetch: (url, init) => server.handle(new Request(url, init), { context, allowedTools: ['pairing'] }),
    }),
  );
  const read = () => client.callTool({ name: 'pairing', arguments: {} });
  const menu = await read();
  assert.deepEqual(menu.structuredContent, { dish: '鴨のロースト' });
  context.allowed = false;
  const denied = await read();
  assert.ok(denied.isError);
  assert.doesNotMatch(JSON.stringify([await client.listTools(), menu, denied]), /private-/);
  assert.doesNotMatch(JSON.stringify(denied), /鴨/);
});
