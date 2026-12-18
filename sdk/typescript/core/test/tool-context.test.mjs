import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { tool } from '@agent-inside/core';
import { bindTools } from '@agent-inside/core/tools';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { actionSdk, lockedStore } from './action-fixture.mjs';

const inputSchema = z.object({ sku: z.string() });

test('standalone reads get a distinct call ID and only public invocation fields', async () => {
  const stock = tool({
    kind: 'read',
    description: 'Stock',
    inputSchema,
    execute: (_, request) => request,
  });
  const [read] = bindTools({ stock });
  const options = { context: {}, abortSignal: new AbortController().signal, progress: async () => {} };
  const invoke = () => read.execute({ sku: 'red' }, options);
  const { toolCallId, ...request } = await invoke();
  assert.ok(toolCallId);
  assert.notEqual((await invoke()).toolCallId, toolCallId);
  assert.deepEqual(request, options);
});

for (const interrupt of [false, true]) {
  test('approval cannot observe action execution keys, interrupted=' + interrupt, async () => {
    const approvals = [];
    let executed;
    const reserve = tool({
      kind: 'action',
      description: 'Reserve',
      inputSchema,
      approval(_, request) {
        approvals.push(request);
        return interrupt ? 'required' : 'not_required';
      },
      preview(_, request) {
        approvals.push(request);
        return { summary: 'Reserve red', revision: 'v1', changes: {} };
      },
      execute(_, request) {
        executed = request;
        return { count: 1 };
      },
    });
    const thread = createAgent({
      model: aiSdk(actionSdk([])),
      tools: { reserve },
      storage: { conversations: lockedStore() },
      execution: { interrupts: true, checkpoints: true, version: '1' },
    }).startThread({ scope: ['tenant', 'user'] });
    const first = await thread.run('reserve');
    if (interrupt) {
      const { interruptId } = first.interrupt;
      await thread.resume({ interruptId, approved: true });
      assert.equal(executed.expectedVersion, 'v1');
      assert.equal(executed.idempotencyKey, interruptId);
    }
    assert.equal(approvals[0].toolCallId, 'write');
    assert.ok(executed.idempotencyKey);
    assert.ok(executed.toolCallId);
    assert.equal(executed.toolCallId, approvals.at(-1).toolCallId);
    for (const approval of approvals) {
      assert.ok(!('expectedVersion' in approval));
      assert.ok(!('idempotencyKey' in approval));
    }
  });
}

for (const approval of ['required', 'not_required']) {
  test('version conflict refresh isolates the input and write context, approval=' + approval, async () => {
    const previews = [];
    let revision = 'v1';
    const reserve = tool({
      kind: 'action',
      description: 'Reserve',
      inputSchema,
      approval,
      preview({ sku }, request) {
        previews.push({ sku, request });
        return { summary: 'Reserve ' + sku, revision, changes: {} };
      },
      execute(input) {
        input.sku = 'changed';
        revision = 'v2';
        return { status: 'version_conflict' };
      },
    });
    const thread = createAgent({
      model: aiSdk(actionSdk([])),
      tools: { reserve },
      storage: { conversations: lockedStore() },
      execution: { interrupts: true, checkpoints: true, version: '1' },
    }).startThread({ scope: ['tenant', 'user'] });
    const first = await thread.run('reserve');
    const renewed =
      approval === 'required'
        ? await thread.resume({ interruptId: first.interrupt.interruptId, approved: true })
        : first;
    assert.equal(renewed.finishReason, 'interrupted');
    assert.equal(renewed.interrupt.summary, 'Reserve red');
    assert.equal(previews.length, approval === 'required' ? 3 : 2);
    for (const { sku, request } of previews) {
      assert.equal(sku, 'red');
      assert.ok(!('expectedVersion' in request));
      assert.ok(!('idempotencyKey' in request));
    }
  });
}

test('a preview is a scoped read even for actions with no approval gate', async () => {
  const { createToolCatalog } = await import('@agent-inside/core');
  const { previewOf } = await import('@agent-inside/core/tools');
  let writes = 0,
    consumed = 0;
  const change = tool({
    kind: 'action',
    description: 'Change stock',
    approval: 'not_required',
    inputSchema: z.object({ sku: z.string().trim().min(1) }),
    preview({ sku }, request) {
      assert.equal(request.idempotencyKey, undefined);
      return { revision: 'private', summary: sku, changes: { stock: { after: 0 } } };
    },
    execute() {
      writes++;
    },
  });
  const [read] = bindTools(createToolCatalog({ check: { tool: previewOf(change), permissions: ['stock'] } }));
  const access = {
    context: {},
    permissions: ['stock'],
    consumeApproval: async () => {
      consumed++;
    },
  };
  await assert.rejects(read.execute({ sku: 'a' }, { ...access, permissions: [] }), /permission/);
  assert.equal(await read.execute({ sku: ' ' }, access), undefined);
  assert.deepEqual(await read.execute({ sku: ' a ' }, access), {
    summary: 'a',
    changes: { stock: { after: 0 } },
  });
  assert.deepEqual([writes, consumed], [0, 0]);
});

test('authorization and preview use the same normalized target even when a schema reuses an object', async () => {
  const { createToolCatalog } = await import('@agent-inside/core');
  const { previewOf } = await import('@agent-inside/core/tools');
  const shared = {};
  const quote = previewOf(
    tool({
      kind: 'action',
      description: 'Change stock',
      approval: 'required',
      inputSchema: inputSchema.transform(value => Object.assign(shared, value)),
      preview({ sku }) {
        return { summary: sku, revision: 'private', changes: {} };
      },
      execute() {
        assert.fail('Unexpected write');
      },
    }),
  );
  const catalog = createToolCatalog(
    { quote: { tool: quote, permissions: ['stock'] } },
    {
      visible: () => true,
      async authorize(_, input) {
        assert.equal(input.sku, 'red');
        shared.sku = 'blue';
      },
    },
  );
  assert.equal((await catalog.read(quote, { sku: 'red' }, {})).summary, 'red');
});
