import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { createToolCatalog, tool } from '@agent-inside/core';
import { bindTools } from '@agent-inside/core/tools';

function scoped({ approval = 'not_required', preview, execute, approve, abortSignal, visible = () => true }) {
  const update = tool({
    kind: 'action',
    description: 'Update stock',
    inputSchema: z.object({ count: z.string().transform(Number) }),
    approval,
    preview,
    execute,
  });
  const catalog = createToolCatalog(
    { update: { tool: update, permissions: ['write'] } },
    {
      visible,
      authorize: async () => {},
    },
  );
  const [operation] = bindTools(catalog.tools);
  return operation.execute({ count: '12' }, { ...catalog.access({ shop: 'east' }, approve), abortSignal });
}

const change = { revision: 'v1', summary: 'Update stock', changes: { count: { before: 3, after: 12 } } };

test('a scoped host receipt cannot authorize a dynamically required action', async () => {
  let previews = 0;
  const result = await scoped({
    approval: ({ count }) => (count > 10 ? 'required' : 'not_required'),
    preview() {
      previews++;
      return change;
    },
    approve: assert.fail,
    execute: assert.fail,
  });
  assert.equal(previews, 1);
  assert.deepEqual(result, { status: 'confirmation_required' });
});

test('scoped actions compare validated previews and forward the matching version and host key', async () => {
  const calls = [];
  const result = await scoped({
    preview(input, request) {
      assert.deepEqual(input, { count: 12 });
      assert.deepEqual(request.context, { shop: 'east' });
      assert.equal('idempotencyKey' in request, false);
      input.count = 0;
      calls.push('preview');
      return calls.length === 1 ? change : { ...change, changes: { count: { after: 12, before: 3 } } };
    },
    async approve(name, input) {
      assert.deepEqual(input, { count: 12 });
      calls.push(name);
      return 'key';
    },
    execute(input, { expectedVersion, idempotencyKey }) {
      calls.push([input.count, expectedVersion, idempotencyKey]);
    },
  });
  assert.equal(result.status, 'completed');
  assert.deepEqual(calls, ['preview', 'update', 'preview', [12, 'v1', 'key']]);
});

test('a change while consuming a scoped receipt stops dispatch even at the same revision', async () => {
  let writes = 0;
  const current = structuredClone(change);
  await assert.rejects(
    scoped({
      preview: () => current,
      async approve() {
        current.changes.count.before++;
        return 'key';
      },
      execute() {
        writes++;
      },
    }),
    /not permitted/,
  );
  assert.equal(writes, 0);
});

test('an invalid or cancelled scoped preview cannot consume a host receipt', async () => {
  const controller = new AbortController();
  for (const preview of [
    () => ({ ...change, revision: '' }),
    () => {
      controller.abort();
      return change;
    },
  ]) {
    await assert.rejects(
      scoped({
        preview,
        approve: assert.fail,
        execute: assert.fail,
        abortSignal: controller.signal,
      }),
      /Invalid tool preview|aborted/i,
    );
  }
});

test('a scoped grant revoked during preview cannot authorize a receipt or a write', async () => {
  for (const revokeAt of [1, 2]) {
    let previews = 0,
      approvals = 0;
    await assert.rejects(
      scoped({
        visible: () => previews < revokeAt,
        preview() {
          previews++;
          return change;
        },
        async approve() {
          approvals++;
          return 'key';
        },
        execute: assert.fail,
      }),
      /not permitted/,
    );
    assert.equal(previews, revokeAt);
    assert.equal(approvals, revokeAt - 1);
  }
});

test('a scoped action cannot use a host receipt after its approval policy tightens', async () => {
  let requirement = 'not_required';
  await assert.rejects(
    scoped({
      approval: () => requirement,
      preview: () => change,
      async approve() {
        requirement = 'required';
        return 'key';
      },
      execute: assert.fail,
    }),
    /not permitted/,
  );
  assert.equal(requirement, 'required');
});

test('a conditional write rejected behind a scoped receipt cannot report success', async () => {
  const result = await scoped({
    preview: () => change,
    approve: async () => 'key',
    execute: () => ({ status: 'version_conflict' }),
  });
  assert.deepEqual(result, { status: 'confirmation_required' });
});
