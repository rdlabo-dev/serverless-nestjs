import { bindOperation } from '../dist/tools/define.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

// Exercise the published declarations with the root consumer compiler and its classic API.
const ts = createRequire(new URL('../../../../package.json', import.meta.url))('typescript');

test('the browser history entry loads only context modules, without providers or schema dependencies', async () => {
  const entry = import.meta.resolve('@agent-inside/core/context');
  const root = new URL('./', entry).href;
  const visited = new Set();
  async function visit(url) {
    if (visited.has(url)) return;
    visited.add(url);
    const source = await readFile(new URL(url), 'utf8');
    for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
      assert.ok(fileName.startsWith('./'), fileName);
      const target = new URL(fileName, url).href;
      assert.ok(target.startsWith(root), target);
      await visit(target);
    }
  }
  await visit(entry);
});

test('shared exports retain their identity across entry points', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const values = new Map();
  for (const path of Object.keys(pkg.exports)) {
    const specifier = pkg.name + path.slice(1);
    const exports = Object.entries(await import(specifier));
    for (const [name, value] of exports) {
      if (values.has(name))
        assert.equal(value, values.get(name), specifier + ' must share the implementation of ' + name);
      values.set(name, value);
    }
  }
});

test('structured assistants, transport and tool types do not pull in the AI SDK', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.peerDependenciesMeta.ai.optional, true);
  const visited = new Set();
  async function visit(url) {
    if (visited.has(url)) return;
    visited.add(url);
    const source = await readFile(new URL(url), 'utf8');
    for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
      if (fileName === 'zod') continue;
      if (fileName === '#turn-wasm') {
        assert.equal(pkg.imports[fileName].workerd, './worker.mjs');
        await visit(new URL('../' + pkg.imports[fileName].default, import.meta.url).href);
        continue;
      }
      if (url.endsWith('.d.ts') && fileName === '@standard-schema/spec') continue;
      assert.ok(fileName.startsWith('.'), fileName);
      const path = url.endsWith('.d.ts') ? fileName.replace(/\.js$/, '.d.ts') : fileName;
      await visit(new URL(path, url).href);
    }
  }
  const portable = import.meta.resolve('@agent-inside/core/tools');
  await visit(portable);
  await visit(portable.replace(/\.js$/, '.d.ts'));
  for (const url of visited) assert.doesNotMatch(url, /\/dist\/(agent|loop|providers|conversation|request)\//);
  const entry = import.meta.resolve('@agent-inside/core/structured');
  await visit(entry);
  await visit(entry.replace(/\.js$/, '.d.ts'));
  assert.ok(
    [...visited].every(url => !url.includes('/dist/request/')),
    'Structured text must not load screen planning',
  );
  const screen = import.meta.resolve('../dist/request/register.js');
  await visit(screen);
  await visit(screen.replace(/\.js$/, '.d.ts'));
});

test('public request and assistant types work with exact optional properties', () => {
  const program = ts.createProgram([fileURLToPath(new URL('./request-types.mts', import.meta.url))], {
    noEmit: true,
    strict: true,
    exactOptionalPropertyTypes: true,
    types: [],
    module: ts.ModuleKind.NodeNext,
    target: ts.ScriptTarget.ES2022,
  });
  assert.deepEqual(
    ts.getPreEmitDiagnostics(program).map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n')),
    [],
  );
});

test('registered actions enforce confirmation', async () => {
  const { z } = await import('zod');
  const root = await import('@agent-inside/core');
  for (const entry of [root, await import('@agent-inside/core/tools')]) assert.ok(!('defineTool' in entry));
  {
    assert.deepEqual(root.ToolKind, { Read: 'read', Action: 'action', Proposal: 'proposal' });
    let approvals = 0;
    let executions = 0;
    const options = {
      description: 'Reserve',
      inputSchema: z.object({}),
      kind: root.ToolKind.Action,
      approval: 'required',
      preview: () => {
        approvals++;
        return { revision: '1', summary: 'Reserve', changes: {} };
      },
      execute: () => ++executions,
    };
    const { bindTools } = await import('@agent-inside/core/tools');
    const [action] = bindTools({ reserve: root.tool(options) });
    const result = await action.execute({}, { context: {} });
    assert.equal(result.status, 'confirmation_required');
    assert.equal(approvals, 1);
    assert.equal(executions, 0);
  }
});

test('a portable adapter validates and projects the same operations without an agent', async () => {
  const { tool, ToolKind } = await import('@agent-inside/core');
  const { bindTools } = await import('@agent-inside/core/tools');
  const { z } = await import('zod');
  let writes = 0;
  const inputSchema = z.strictObject({ sku: z.string() });
  const [stock, reserve] = bindTools({
    stock: tool({
      kind: ToolKind.Read,
      description: 'Read',
      inputSchema,
      execute: ({ sku }, { context }) => context[sku],
    }),
    reserve: tool({
      kind: ToolKind.Action,
      description: 'Reserve',
      inputSchema,
      approval: (_, { context }) => (context.allowed ? 'not_required' : 'required'),
      preview: () => ({ revision: '1', summary: 'Reserve', changes: {} }),
      execute: () => ({ privateId: 'secret', count: ++writes }),
      toModelOutput: ({ count }) => ({ count }),
    }),
  });
  const options = { context: { red: 3, allowed: true } };
  assert.equal(stock.kind, ToolKind.Read);
  assert.equal(reserve.kind, ToolKind.Action);
  assert.equal(stock.parameters.type, 'object');
  const invalid = [];
  await stock.execute({ sku: 1, private: 3 }, { ...options, onInvalidArguments: fields => invalid.push(fields) });
  assert.deepEqual(invalid, [['sku']]);
  assert.equal(await stock.execute({ sku: 'red' }, options), 3);
  assert.equal(await reserve.execute({ sku: 1 }, options), undefined);
  assert.deepEqual(await reserve.execute({ sku: 'red' }, { context: { allowed: false } }), {
    status: 'confirmation_required',
  });
  assert.deepEqual(await reserve.execute({ sku: 'red' }, options), { status: 'completed', count: 1 });
  assert.equal(writes, 1);
});

test('portable input defaults do not relax the strict model declaration', async () => {
  const { tool, ToolKind } = await import('@agent-inside/core');
  const { bindTools } = await import('@agent-inside/core/tools');
  const { z } = await import('zod');
  const definition = {
    description: 'Reserve',
    kind: ToolKind.Action,
    inputSchema: z.strictObject({ quantity: z.number().default(1) }),
    approval: 'not_required',
    execute: ({ quantity }) => quantity,
    toModelOutput: quantity => ({ quantity }),
  };
  const model = bindOperation({ name: 'reserve', ...definition });
  assert.deepEqual(model.parameters.required, ['quantity']);
  const [portable] = bindTools({ reserve: tool(definition) });
  assert.deepEqual(portable.parameters.required ?? [], []);
  assert.deepEqual(await portable.execute({}, { context: {} }), { status: 'completed', quantity: 1 });
});

test('all model operation kinds distinguish optional input from explicit defaults', async () => {
  const { z } = await import('zod');
  const { ToolKind } = await import('@agent-inside/core');
  for (const options of [
    { kind: ToolKind.Read, execute: () => 1 },
    {
      kind: ToolKind.Action,
      approval: 'required',
      preview: () => ({ revision: '1', summary: 'Reserve', changes: {} }),
      execute: () => 1,
    },
    { kind: ToolKind.Proposal },
  ]) {
    for (const required of [true, false]) {
      const inputSchema = z.object({
        sku: z.string(),
        detail: required ? z.boolean().default(false) : z.boolean().optional(),
      });
      const operation = bindOperation({ name: 'stock', description: 'Stock', inputSchema, ...options });
      assert.equal(operation.strict, required);
      assert.equal(operation.parameters.additionalProperties, false);
      assert.deepEqual(operation.parameters.required, required ? ['sku', 'detail'] : ['sku']);
    }
  }
});

test('portable tools require a kind and have no public low-level builders', async () => {
  const root = await import('@agent-inside/core');
  const { z } = await import('zod');
  assert.throws(() => root.tool({ description: 'Stock', inputSchema: z.object({}), execute: () => 12 }), /kind/);
  for (const entry of [root, await import('@agent-inside/core/tools'), await import('@agent-inside/core/structured')]) {
    assert.equal('defineTool' in entry, false);
    assert.equal('defineTerminalTool' in entry, false);
  }
});

test('only the root entry constructs agents', async () => {
  const sdk = await import('@agent-inside/core/ai-sdk');
  const root = await import('@agent-inside/core');
  assert.equal(typeof root.createAgent, 'function');
  for (const entry of [root, sdk, await import('@agent-inside/core/structured')]) {
    assert.equal('createAgentHandler' in entry, false);
    assert.equal('createStructuredAgent' in entry, false);
    if (entry !== root) assert.equal('createAgent' in entry, false);
  }
  for (const key of ['tool', 'fromAiSdkTool', 'toAiSdkTools', 'toolContext', 'toolProgress'])
    assert.equal(key in sdk, false, key);
});
