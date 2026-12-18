// Scripted requests only. Report compact UTF-8 JSON bytes, never synthetic usage as token counts.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { createToolCatalog, definePermissions, tool } from '@agent-inside/core';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { z } from 'zod';
import { localAuth, principal } from '../examples/typescript/support/local-auth.mjs';
import { replay } from './replay.mjs';

const permissions = definePermissions({ Use: 'inventory.use', Private: 'inventory.private' });
const inputSchema = z.strictObject({ sku: z.string() });
const args = { sku: 'red' };
const privateFields =
  /internal-revision|private-warning|inventory\.private|idempotencyKey|expectedVersion|"approval"|"preview"|"revision"/;

async function measure(workers, size, policy, target, restricted = false) {
  const auth = localAuth(permissions, async () => ({
    context: {},
    permissions: restricted ? ['inventory.use'] : ['inventory.use', 'inventory.private'],
    accessVersion: '1',
  }));
  const executions = [];
  const previews = [];
  const entries = {};
  for (let i = 0; i < size; i++) {
    const name = 'stock_' + i;
    const common = {
      description: 'Inventory operation ' + i,
      inputSchema,
      execute(input) {
        executions.push({ name, args: input });
        return { available: 12 };
      },
    };
    const preview = () => {
      previews.push(name);
      return {
        revision: 'internal-revision',
        summary: 'Reserve red',
        changes: { available: { before: 12, after: 11 } },
        warnings: ['private-warning'],
      };
    };
    entries[name] = {
      permissions: i >= size - 2 ? ['inventory.use', 'inventory.private'] : ['inventory.use'],
      tool:
        i % 2 === 0
          ? tool({ kind: 'read', ...common })
          : tool({
              kind: 'action',
              ...common,
              approval: policy === 'required' ? 'required' : 'not_required',
              ...(policy === 'plain' ? {} : { preview }),
            }),
    };
  }
  const hidden = ['stock_' + (size - 2), 'stock_' + (size - 1)];
  const names = Object.keys(entries).filter(name => !restricted || !hidden.includes(name));
  let declarations;
  function inspect(input) {
    const json = JSON.stringify(input);
    assert.doesNotMatch(json, privateFields);
    if (restricted) for (const name of hidden) assert.ok(!json.includes(name), 'Unauthorized tool disclosed');
  }
  const mock = replay(
    {
      next(input) {
        inspect(input);
        if (declarations) return { text: '12 bottles' };
        assert.deepEqual(
          input.tools
            .map(t => t.name)
            .filter(name => name.startsWith('stock_'))
            .sort(),
          names.sort(),
        );
        declarations = JSON.stringify(input.tools);
        return { name: target, args };
      },
      review(_, input) {
        inspect(input);
        return 'accept';
      },
    },
    workers,
  );
  const provider = workers
    ? mock
    : {
        ...mock,
        jev(input, signal) {
          inspect(input);
          return mock.jev(input, signal);
        },
      };
  const agent = createAgent({
    model: workers ? provider : aiSdk(provider),
    tools: createToolCatalog(entries),
    auth,
  });
  const turn = await agent.run('Check inventory', { principal });
  assert.equal(turn.finishReason, 'completed');
  const read = target === 'stock_0';
  const blocked = !read && policy === 'required';
  assert.deepEqual(executions, blocked ? [] : [{ name: target, args }]);
  assert.deepEqual(previews, read || policy === 'plain' ? [] : [target]);
  const stages = turn.usage.calls.map(call => call.stage);
  assert.deepEqual(
    stages,
    read ? ['classify', 'generate', 'review', 'generate', 'review'] : ['classify', 'generate', 'review'],
  );
  return { declarations, calls: stages.length };
}

const tokenizer = process.argv.includes('--tokens')
  ? createRequire(import.meta.url)('js-tiktoken').getEncoding('o200k_base')
  : undefined;
const rows = [];
for (const workers of [false, true])
  for (const size of [10, 50, 100]) {
    const row = { provider: workers ? 'workers' : 'sdk', size };
    let baseline;
    for (const policy of ['plain', 'preview', 'required']) {
      const read = await measure(workers, size, policy, 'stock_0');
      const action = await measure(workers, size, policy, 'stock_1');
      baseline ??= read.declarations;
      assert.equal(read.declarations, baseline);
      assert.equal(action.declarations, baseline);
      row[policy + 'Bytes'] = Buffer.byteLength(read.declarations);
      row.readCalls = read.calls;
      row.actionCalls = action.calls;
    }
    await measure(workers, size, 'required', 'stock_0', true);
    if (tokenizer) row.o200kTokens = tokenizer.encode(baseline).length;
    rows.push(row);
  }
console.table(rows);
