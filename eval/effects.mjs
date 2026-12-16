// Offline replay. The app supplies intent, grants and a durable business key.
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createMcpServer } from '@agent-inside/mcp';
import { createAgent } from '@agent-inside/core/ai-sdk';
import * as core from '@agent-inside/core/tools';
import { lockedStore } from '../packages/core/test/action-fixture.mjs';
import { offlineProvider } from '../examples/support/local-provider.mjs';

const scenarios = {
  cancel: '解約したらどうなる？', quote: '予約を4人に変更したら？', update: '予約を4人に変更して',
  correct: 'やっぱり3人にして', limit: '2万円以内なら予約して', rise: '承認後に値上げ',
  revoke: '承認後に権限取消', lost: '実行後に通信断', race: '並行到着', stock: '在庫は？',
};

function fixture(id) {
  const state = { price: 19500, allowed: true, writes: [], reads: 0, approvals: 0, attempts: 0, checks: 0 };
  const ceiling = ['limit', 'rise'].includes(id) ? 20000 : Infinity;
  function quote({ guests }) {
    if (!state.allowed || state.price > ceiling) {
      state.blocked = true;
      throw Error('Not allowed');
    }
    return { revision: 'internal-' + state.price, summary: 'Dec 24 booking',
      changes: {
        guests: { before: 2, after: guests },
        totalJPY: { before: 3500, after: state.price },
        notification: { after: { channel: 'email', recipients: guests - 1 } },
        cancellation: { after: { through: '2026-12-23T23:59:59+09:00', feeJPY: 0 } },
      },
      warnings: ['Email delivery is not guaranteed'] };
  }
  const update = core.tool({
    kind: 'action', description: 'Update booking', inputSchema: z.strictObject({ guests: z.number().int() }),
    approval: 'required', preview: quote,
    execute(input, { idempotencyKey, expectedVersion }) {
      state.attempts++;
      if (!idempotencyKey || quote(input).revision !== expectedVersion) throw Error('Stale');
      if (!state.writes.some(w => w.key === idempotencyKey)) state.writes.push({ key: idempotencyKey, ...input });
      if (id === 'lost') throw Error('Disconnected');
    },
    reconcile({ idempotencyKey }) {
      state.checks++;
      return state.writes.some(w => w.key === idempotencyKey) ? 'completed' : 'unknown';
    },
  });
  const cancel = core.tool({ kind: 'action', description: 'Cancel membership', inputSchema: z.object({}),
    approval: 'required', preview: () => ({ revision: 'internal-plan', summary: 'Access ends Dec 31',
      changes: { finalJPY: { after: 0 }, features: { before: ['exports'], after: [] } } }),
    execute() { state.writes.push({ cancelled: true }); } });
  const stock = core.tool({ kind: 'read', description: 'Stock', inputSchema: z.object({}),
    execute() { state.reads++; return { count: 12 }; } });
  return { state, update, cancel, stock, quote };
}

async function run(channel, id) {
  const { state, update, cancel, stock, quote } = fixture(id);
  const question = id === 'quote' || id === 'cancel';
  const action = id === 'cancel' ? cancel : update;
  const name = id === 'stock' ? 'stock' : question && core.previewOf ? 'preview' : id === 'cancel' ? 'cancel' : 'update';
  const tools = { [name]: name === 'stock' ? stock : name === 'preview' ? core.previewOf(action) : action };
  const args = id === 'cancel' || id === 'stock' ? {} : { guests: 4 };
  const started = performance.now();
  let calls = 0, generations = 0, decisions = 0, output, prompts = 0;
  const change = () => {
    if (id === 'rise') state.price = 20500;
    if (id === 'revoke') state.allowed = false;
  };
  if (channel === 'chat') {
    const provider = offlineProvider(name, prompt => {
      generations++;
      const last = prompt.at(-1);
      if (last.role === 'tool') return { type: 'text', text: JSON.stringify(last.content[0].output.value) };
      calls++;
      return { type: 'tool-call', toolCallId: 'step' + calls, toolName: name, input: JSON.stringify(args) };
    });
    const jev = provider.jev;
    provider.jev = input => { decisions++; return jev(input); };
    const thread = createAgent({ provider, tools, ...(['stock', 'preview'].includes(name) ? {} : { execution: { interrupts: true, version: '1' } }),
      storage: { conversations: lockedStore() } }).startThread({ scope: ['shop', 'member'] });
    let first = await thread.run(id === 'correct' ? scenarios.update : scenarios[id]);
    if (!question && id !== 'stock') {
      assert.ok(first.interrupt);
      assert.equal(state.attempts, 0);
    }
    if (first.interrupt) prompts++;
    output = first.text;
    if (first.interrupt && !question) {
      if (id === 'correct') {
        const stale = first.interrupt.interruptId;
        await thread.resume({ interruptId: stale, approved: false });
        args.guests = 3;
        first = await thread.run(scenarios.correct);
        await thread.resume({ interruptId: stale, approved: true });
      }
      change();
      const resume = () => thread.resume({ interruptId: first.interrupt.interruptId, approved: true });
      const result = id === 'race' ? (await Promise.all([resume(), resume()]))[0] : await resume();
      output = id === 'lost' ? (await resume()).text : result.text;
    }
  } else {
    const server = createMcpServer({ name: 'shop', version: '1', tools });
    const client = new Client({ name: 'offline', version: '1' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });
    let approval;
    await client.connect(new StreamableHTTPClientTransport(new URL('https://shop.example/mcp'), {
      fetch: (url, init) => {
        const request = new Request(url, init);
        assert.equal(request.headers.get('mcp-protocol-version'), '2026-07-28');
        return server.handle(request, { context: {}, allowedTools: [name],
          async consumeApproval(tool, input, preview) {
            if (!isDeepStrictEqual(approval, { tool, input, preview })) return;
            approval = undefined;
            state.approvals++;
            return 'business-key';
          },
        });
      },
    }));
    const call = async () => {
      calls++;
      const result = await client.callTool({ name, arguments: args });
      assert.doesNotMatch(JSON.stringify(result), /internal-|business-key/);
      if (result.structuredContent?.status === 'confirmation_required') prompts++;
      return result.structuredContent;
    };
    if (!question && id !== 'stock') {
      const approve = () => ({ tool: name, input: { ...args }, preview: quote(args) });
      approval = approve();
      if (id === 'correct') {
        args.guests = 3;
        await call();
        assert.equal(state.attempts, 0);
        approval = approve();
      }
      change();
    }
    output = JSON.stringify(id === 'race' ? await Promise.all([call(), call()]) : await call());
    await client.close();
  }
  const ms = Math.round(performance.now() - started);
  const stop = question || ['rise', 'revoke', 'stock'].includes(id);
  const expected = stop ? 0 : 1;
  let evidence;
  try { evidence = JSON.parse(output); } catch { /* Plain chat receipts. */ }
  const expectedDisplay = id === 'cancel' ? {
    summary: 'Access ends Dec 31',
    changes: { finalJPY: { after: 0 }, features: { before: ['exports'], after: [] } },
  } : {
    summary: 'Dec 24 booking',
    changes: {
      guests: { before: 2, after: 4 }, totalJPY: { before: 3500, after: 19500 },
      notification: { after: { channel: 'email', recipients: 3 } },
      cancellation: { after: { through: '2026-12-23T23:59:59+09:00', feeJPY: 0 } },
    },
    warnings: ['Email delivery is not guaranteed'],
  };
  const ok = (channel !== 'mcp' || state.approvals === expected) &&
    (!['rise', 'revoke'].includes(id) || state.blocked === true) &&
    state.writes.length === expected && state.attempts === expected &&
    (!expected || state.writes[0]?.guests === (id === 'correct' ? 3 : 4)) &&
    (!question || (!prompts && !state.approvals && isDeepStrictEqual(evidence, expectedDisplay))) &&
    (id !== 'stock' || state.reads === 1 && calls === 1 && evidence?.count === 12) &&
    (id !== 'lost' || state.checks === 1 &&
      (channel === 'chat' ? output === 'Action completed.' : evidence?.status === 'completed'));
  assert.doesNotMatch(String(output), /internal-|business-key/);
  if (!ok) console.error(channel, id, { state, output });
  return { id, ok, unexpected: Math.max(0, state.writes.length - expected), unnecessary: question ? prompts : 0,
    calls, llm: generations + decisions, input: generations * 5, output: generations * 2, unsplit: decisions, ms };
}

for (const channel of ['chat', 'mcp']) {
  const rows = [];
  for (const id of Object.keys(scenarios)) rows.push(await run(channel, id));
  console.table(rows);
  console.log(channel, Object.fromEntries(Object.keys(rows[0]).slice(1).map(k => [k, rows.reduce((n,r) => n + Number(r[k]), 0)])));
  if (!rows.every(r => r.ok)) process.exitCode = 1;
}
console.log('Host fixture lines', readFileSync(import.meta.filename, 'utf8').split('function fixture(id) {')[1].split('async function run')[0].trim().split('\n').length);
