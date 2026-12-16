import { bindOperation } from '../dist/tools/define.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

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
  const { openTranscript } = await import('@agent-inside/core/context');
  assert.equal(typeof openTranscript, 'function');
});

test('public imports resolve to JavaScript and declarations and share common runtime values', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const values = new Map();
  for (const [path, entry] of Object.entries(pkg.exports)) {
    const specifier = pkg.name + path.slice(1);
    const exports = Object.entries(await import(specifier));
    assert.ok(exports.length, specifier);
    for (const [name, value] of exports) {
      if (name === 'createAgent' && path === './ai-sdk') {
        assert.notEqual(value, (await import('@agent-inside/core'))[name]);
        continue;
      }
      if (values.has(name))
        assert.equal(value, values.get(name), specifier + ' must share the implementation of ' + name);
      values.set(name, value);
    }
    assert.ok((await readFile(new URL('../' + entry.types, import.meta.url), 'utf8')).length, entry.types);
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
    [...visited].every((url) => !url.includes('/dist/request/')),
    'Structured text must not load screen planning',
  );
  const screen = import.meta.resolve('../dist/request/index.js');
  await visit(screen);
  await visit(screen.replace(/\.js$/, '.d.ts'));
  const { createStructuredAssistant, estimateStructuredTokens } =
    await import('@agent-inside/core/experimental/structured');
  for (const fn of [createStructuredAssistant, estimateStructuredTokens])
    assert.equal(typeof fn, 'function');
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
    ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')),
    [],
  );
});

test('the README first conversation type-checks as a strict Node ESM module', async () => {
  const markdown = await readFile(new URL('../../../README.md', import.meta.url), 'utf8');
  const source = markdown.split('## First conversation')[1]?.split('```js\n')[1]?.split('```')[0];
  const http = (await readFile(new URL('../../../docs/http.md', import.meta.url), 'utf8'))
    .split('```ts\n')[1]
    ?.split('```')[0];
  assert.ok(http?.includes('agent.run(') && http.includes('ToolContext<Services>'));
  assert.ok(source?.includes('startThread()') && source.includes('.run('));
  const guide = await readFile(new URL('../../../docs/conversations.md', import.meta.url), 'utf8');
  const action = guide.split('### Actions and existing tools')[1]?.split('```js\n')[1]?.split('```')[0];
  assert.ok(action?.includes('stock, reserve'));
  const combined =
    source.split('const agent =')[0] +
    `
    declare const user:string;
    type Args = {sku:string,quantity:number};
    declare const inventory: {
      find(user:string, sku:string): Promise<{available:number; version:string} | undefined>;
      reserveOnce(user:string, args:Args, options:{idempotencyKey?:string; expectedVersion?:string}): Promise<{quantity:number; privateId:string}>;
    };
    ${action}
    export {stock,reserve};
  `;
  const options = {
    declaration: true,
    emitDeclarationOnly: true,
    strict: true,
    types: ['node'],
    module: ts.ModuleKind.NodeNext,
    target: ts.ScriptTarget.ES2022,
  };
  const host = ts.createCompilerHost(options);
  const file = ts.sys.resolvePath('first.mts');
  const endpoint = ts.sys.resolvePath('endpoint.mts');
  const actions = ts.sys.resolvePath('actions.mts');
  // Resolve as a downstream package, outside Core's self-reference boundary.
  const screen = fileURLToPath(new URL('../../../screen.mts', import.meta.url));
  const screenExample = (await readFile(new URL('../../../docs/tools.md', import.meta.url), 'utf8'))
    .split('```ts\n')[1]
    ?.split('```')[0];
  assert.ok(screenExample?.includes('draftReply(stock,'));
  const examples = new Map([
    [file, source],
    [endpoint, http],
    [actions, combined],
    [
      screen,
      screenExample +
        `
export { tool, stock };
export const draft = draftReply(stock, { instructions: 'Count' });`,
    ],
  ]);
  const read = host.readFile;
  host.readFile = (path) => examples.get(path) ?? read(path);
  const program = ts.createProgram(
    [...examples.keys(), fileURLToPath(new URL('./assistant-types.mts', import.meta.url))],
    options,
    host,
  );
  assert.deepEqual(
    ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')),
    [],
  );
});

test('registered actions enforce confirmation', async () => {
  const { z } = await import('zod');
  const root = await import('@agent-inside/core');
  for (const entry of [root, await import('@agent-inside/core/tools')]) assert.ok(!('defineTool' in entry));
  {
    const entry = await import('@agent-inside/core/structured');
    assert.equal(entry.ToolKind, root.ToolKind);
    assert.deepEqual(entry.ToolKind, { Read: 'read', Action: 'action', Proposal: 'proposal' });
    let approvals = 0;
    let executions = 0;
    const options = {
      description: 'Reserve',
      inputSchema: z.object({}),
      kind: entry.ToolKind.Action,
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
  const { tool, bindTools, ToolKind } = await import('@agent-inside/core/tools');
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
      approval: (_, { context }) => context.allowed ? 'not_required' : 'required',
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
  await stock.execute({ sku: 1, private: 3 }, { ...options, onInvalidArguments: (fields) => invalid.push(fields) });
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
  const { bindTools, tool, ToolKind } = await import('@agent-inside/core/tools');
  const { z } = await import('zod');
  const definition = {
    description: 'Reserve',
    kind: ToolKind.Action,
    inputSchema: z.strictObject({ quantity: z.number().default(1) }),
    approval: 'not_required',
    execute: ({ quantity }) => quantity,
    toModelOutput: (quantity) => ({ quantity }),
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
    { kind: ToolKind.Action, approval: 'required', preview: () => ({ revision: '1', summary: 'Reserve', changes: {} }), execute: () => 1 },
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

test('the SDK adapter exposes only model and agent integration', async () => {
  const sdk = await import('@agent-inside/core/ai-sdk');
  for (const key of ['tool', 'fromAiSdkTool', 'toAiSdkTools', 'toolContext', 'toolProgress'])
    assert.equal(key in sdk, false, key);
});
