import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { checkWorker } from './worker-consumer.mjs';
import { checkPackage } from './packages.mjs';

// The consumer must resolve only the installed tarballs and their declared dependencies.
const root = mkdtempSync(join(tmpdir(), 'agent-inside-'));
function npm(args, cwd) {
  return execFileSync('npm', args, { cwd, encoding: 'utf8' });
}
function pinned(name) {
  return name + '@' + JSON.parse(readFileSync('node_modules/' + name + '/package.json')).version;
}
function compile(cwd, ...flags) {
  execFileSync(
    process.execPath,
    [resolve('node_modules/typescript/bin/tsc'), '--strict', '--module', 'nodenext', '--target', 'es2022', ...flags],
    { cwd, stdio: 'inherit' },
  );
}

// Exercise both type and value exports from the installed package. A missing
// peer must not be hidden by skipLibCheck or by the checkout's node_modules.
function checkToolContract(cwd, sdk) {
  const entries = ['', '/tools', '/structured', ...(sdk ? ['/ai-sdk'] : [])];
  const removed = [
    'defineTool',
    'defineTerminalTool',
    'defineReads',
    'fromAiSdkTool',
    'toAiSdkTools',
    'createStructuredAgent',
    'createAgentHandler',
    'toolContext',
    'toolProgress',
    'ServerTool',
    'ToolExecutionOptions',
  ];
  const checks = entries
    .map((entry, index) => {
      const path = '@agent-inside/core' + entry;
      const names = [...removed];
      if (entry === '/ai-sdk') names.push('tool');
      if (entry === '/ai-sdk' || entry === '/structured') names.push('createAgent');
      return [
        `import * as entry${index} from '${path}';`,
        ...names.map(
          name =>
            `// @ts-expect-error Removed from ${path}\nimport type { ${name} as removed${index}_${name} } from '${path}';`,
        ),
        `for (const name of ${JSON.stringify(names)}) if (name in entry${index}) throw Error('${path} still exports ' + name);`,
      ].join('\n');
    })
    .join('\n');
  const fixture = sdk
    ? `
    import { tool as sdkTool } from 'ai';
    const foreign = sdkTool({ description: 'Stock', inputSchema, execute: () => 1 });
    let rejected = false;
    try {
      // @ts-expect-error An SDK tool cannot be registered as a portable tool.
      bindTools({ foreign });
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      rejected = true;
    }
    if (!rejected) throw Error('SDK tool accepted');
  `
    : `
    let writes = 0;
    export const catalog = {reserve: tool({
          kind: ToolKind.Action, description: 'Reserve', inputSchema,
          approval: 'not_required',
          preview: ({ sku }) => ({ revision: 'v1', summary: 'Reserve ' + sku, changes: { sku: { after: sku } } }),
          execute({ sku }, { expectedVersion }) {
            if (expectedVersion !== 'v1' || sku !== 'red') throw Error('Wrong version or input');
            writes++;
          },
        })};
    await bindTools(catalog)[0].execute({ sku: 'red' }, { context: {} });
    if (writes !== 1) throw Error('Expected one write');
  `;
  writeFileSync(
    join(cwd, 'contract.mts'),
    checks +
      `
    import { ToolKind, tool } from '@agent-inside/core';
    import { bindTools } from '@agent-inside/core/tools';
    import { z } from 'zod';
    const inputSchema = z.object({ sku: z.string() });
  ` +
      fixture,
  );
  compile(
    cwd,
    ...(sdk ? [] : ['--exactOptionalPropertyTypes', '--declaration']),
    '--skipLibCheck',
    'false',
    'contract.mts',
  );
  if (!sdk) {
    execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        "import assert from 'node:assert/strict'; assert.throws(() => import.meta.resolve('ai'), { code: 'ERR_MODULE_NOT_FOUND' });",
      ],
      { cwd },
    );
    assert.doesNotMatch(
      readFileSync(join(cwd, 'contract.d.mts'), 'utf8'),
      /['"](?:ai|@ai-sdk)(?:\/|['"])|core\/dist\//,
    );
  }
  execFileSync(process.execPath, ['contract.mjs'], { cwd, stdio: 'inherit' });
}

const consumers = {
  client: {
    packages: ['core'],
    peers: [],
    entries: ['', '/client', '/provider', '/testing', '/context', '/structured'],
  },
  tools: { packages: ['core'], peers: ['zod'], entries: ['/tools', '/context/schema', '/cloudflare'] },
  runtime: { packages: ['core'], peers: ['ai', 'zod', '@types/node'], entries: ['', '/ai-sdk', '/vercel'] },
  mcp: {
    entries: ['/tools'],
    packages: ['core', 'mcp'],
    peers: ['zod', '@types/node', '@modelcontextprotocol/client'],
  },
  agent: {
    entries: ['/openrouter'],
    packages: ['core'],
    peers: [
      'valibot',
      '@valibot/to-json-schema',
      'zod',
      '@types/node',
      'ai',
      '@openrouter/ai-sdk-provider',
      '@openrouter/sdk',
    ],
  },
  shared: {
    packages: ['core', 'mcp', 'auth'],
    peers: ['zod', '@types/node', 'ai', '@modelcontextprotocol/client'],
  },
  otel: { packages: ['core', 'otel'], peers: ['@opentelemetry/api', '@types/node', 'ai', 'zod'] },
};

try {
  const packs = JSON.parse(npm(['pack', '--workspaces', '--ignore-scripts', '--json', '--pack-destination', root]));
  const byName = new Map(packs.map(pkg => [pkg.name, pkg]));
  const workspace = name => byName.get('@agent-inside/' + name);
  // Check before npm can resolve an incompatible peer from the registry.
  const version = workspace('core').version;
  for (const name of ['auth', 'mcp', 'otel']) {
    const manifest = JSON.parse(readFileSync('sdk/typescript/' + name + '/package.json', 'utf8'));
    assert.equal(manifest.peerDependencies['@agent-inside/core'], version, name + ' must target the packed Core');
  }
  const tarball = name => join(root, workspace(name).filename);
  const checked = new Set();
  for (const [name, { packages, peers, entries }] of Object.entries(consumers)) {
    const cwd = join(root, name);
    mkdirSync(cwd);
    writeFileSync(join(cwd, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
    const install = (...dependencies) =>
      npm(['install', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline', ...dependencies], cwd);
    install(...packages.map(tarball), ...peers.map(pinned));
    for (const pkg of packages.map(workspace)) {
      if (checked.has(pkg.name)) continue;
      checkPackage(pkg, cwd, workspace('core').version);
      checked.add(pkg.name);
    }
    if (entries) {
      const imports = entries
        .map((path, i) => `import * as entry${i} from '@agent-inside/core${path}'; void entry${i};`)
        .join('\n');
      writeFileSync(join(cwd, 'imports.mts'), imports);
      // Check the minimal peer set before installing Auth or Workers types.
      if (name !== 'client') compile(cwd, '--noEmit', 'imports.mts');
      execFileSync(process.execPath, ['--input-type=module', '-e', imports], { cwd });
    }
    if (name === 'tools' || name === 'runtime') checkToolContract(cwd, name === 'runtime');
    if (name === 'tools') {
      mkdirSync(join(cwd, 'examples/typescript'), { recursive: true });
      copyFileSync('examples/typescript/worker.mjs', join(cwd, 'examples/typescript/worker.mjs'));
      await checkWorker(cwd);
      continue;
    }
    if (name === 'runtime') {
      for (const example of [
        'history',
        'restaurant/journey',
        'file-threads',
        'support/local-provider',
        'support/inventory',
      ]) {
        const file = 'examples/typescript/' + example + '.mjs';
        mkdirSync(join(cwd, dirname(file)), { recursive: true });
        copyFileSync(file, join(cwd, file));
      }
      execFileSync(
        process.execPath,
        ['--test', 'examples/typescript/history.mjs', 'examples/typescript/restaurant/journey.mjs'],
        { cwd, stdio: 'inherit' },
      );
      continue;
    }
    if (name === 'otel') {
      const observer = "import {openTelemetry} from '@agent-inside/otel'; const observe = openTelemetry();";
      writeFileSync(
        join(cwd, 'observer.mts'),
        observer + "const listener: (event: import('@agent-inside/core').AgentEvent) => void = observe;",
      );
      compile(cwd, '--noEmit', 'observer.mts');
      execFileSync(process.execPath, ['--input-type=module', '-e', observer], { cwd });
      continue;
    }
    if (name === 'client') {
      writeFileSync(join(cwd, 'core-only.mts'), readFileSync('test/typescript/core-only.mts'));
      copyFileSync('test/typescript/provider.mts', join(cwd, 'provider.mts'));
      execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
        import assert from 'node:assert/strict';
        await import('@agent-inside/core/access');
        for (const path of ['http', 'errors', 'presentation', 'experimental/agent', 'experimental/structured'])
          assert.throws(() => import.meta.resolve('@agent-inside/core/' + path), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
        for(const peer of ['ai','zod','@nestjs/common'])assert.throws(()=>import.meta.resolve(peer),{code:'ERR_MODULE_NOT_FOUND'});
      `,
        ],
        { cwd },
      );
      writeFileSync(
        join(cwd, 'client.mts'),
        "import {createAgentClient} from '@agent-inside/core/client'; const client=createAgentClient({endpoint:'/chat'}); const reply=await client.send('red'); if(reply.finishReason==='completed') reply.data.text.toUpperCase(); else reply.interrupt.summary.toUpperCase();",
      );
      compile(
        cwd,
        '--exactOptionalPropertyTypes',
        '--declaration',
        'core-only.mts',
        'provider.mts',
        'client.mts',
        'imports.mts',
      );
      execFileSync(process.execPath, ['core-only.mjs'], { cwd });
      continue;
    }
    if (name === 'mcp') {
      const readme = readFileSync('README.md', 'utf8');
      const booking = readme.match(/^```ts\r?\n([\s\S]*?)^```/m)?.[1];
      assert.ok(booking, 'Document the booking action and approval setup');
      const snippets = readme.matchAll(/^```js\r?\n([\s\S]*?)^```/gm);
      const [intro, mcp] = Array.from(snippets, match => match[1]);
      assert.ok(mcp, 'Document how to serve the chat tools over MCP');
      const lookup = intro?.match(/const tools = \{[\s\S]*?^\};/m)?.[0];
      assert.ok(
        lookup && readFileSync('docs/typescript/README.md', 'utf8').includes(lookup),
        'Use the same lookup in the README and the runnable guide',
      );
      writeFileSync(
        join(cwd, 'intro.mts'),
        `
        declare const model: import('@agent-inside/core').Provider;
        import type { ActionContext, ThreadStore, ToolPreview } from '@agent-inside/core';
        declare const conversations: Required<ThreadStore>;
        declare function quoteBooking(input: { guests: number }): Promise<ToolPreview>;
        declare function changeBooking(input: { guests: number }, context: ActionContext<object>): Promise<{ guests: number }>;
        declare const venue: { findTables(guests: number): string[] };
        ${intro}
        ${mcp}
        { ${booking} }
      `,
      );
      compile(cwd, '--noEmit', 'intro.mts');
    }
    if (name === 'agent') {
      const first = readFileSync('docs/typescript/README.md', 'utf8').match(/^```js\r?\n([\s\S]*?)^```/m)?.[1];
      assert.ok(first, 'Document the first conversation in a JavaScript block');
      assert.doesNotMatch(first, /from ['"]\./, 'The first conversation must work outside the checkout');
      writeFileSync(join(cwd, 'first.mts'), first);
      const action = readFileSync('docs/typescript/conversations.md', 'utf8')
        .split('### Actions and existing tools')[1]
        .match(/^```js\r?\n([\s\S]*?)^```/m)[1];
      writeFileSync(
        join(cwd, 'actions.mts'),
        `
        import { createAgent, tool, ToolKind, type Provider } from '@agent-inside/core';
        import { z } from 'zod';
        declare const model: Provider;
        const stock = tool({
          kind: ToolKind.Read, description: 'Count bottles',
          inputSchema: z.object({ sku: z.string() }),
          execute: ({ sku }) => inventory.find(user, sku),
        });
        declare const user: string;
        type Args = { sku: string; quantity: number };
        declare const inventory: {
          find(user: string, sku: string): Promise<{available: number; version: string} | undefined>;
          reserveOnce(user: string, args: Args, options: {idempotencyKey?: string; expectedVersion?: string}): Promise<{quantity: number; privateId: string}>;
        };
        ${action}
        export { stock, reserve };
      `,
      );
      const toolsGuide = readFileSync('docs/typescript/tools.md', 'utf8');
      function toolExample(heading, guide = toolsGuide) {
        const section = guide.split('## ' + heading + '\n')[1]?.split('\n## ')[0];
        const code = section?.match(/^```ts\r?\n([\s\S]*?)^```/m)?.[1];
        assert.ok(code, 'Missing TypeScript example in ' + heading);
        return code;
      }
      writeFileSync(
        join(cwd, 'tables.mts'),
        toolExample('Look up tables') +
          '\ndeclare const venue: { findTables(guests: number): string[] };\nexport { tables };',
      );
      writeFileSync(
        join(cwd, 'migration.mts'),
        toolExample('Define each operation once', readFileSync('docs/typescript/tool-migration.md', 'utf8')),
      );
      const booking = toolExample('Ask what would change');
      writeFileSync(
        join(cwd, 'booking.mts'),
        booking +
          `
        interface BookingService {
          quote(guests: number): Promise<{
            revision: string; date: string; current: { guests: number; totalJPY: number }; totalJPY: number;
          }>;
          change(guests: number, options: { expectedVersion: string; idempotencyKey: string }): Promise<{ guests: number; totalJPY: number }>;
        }
        export { bookingTools };
      `,
      );
      const screen = toolExample('Restrict a screen to the current shop');
      writeFileSync(join(cwd, 'screen.mts'), screen + '\nexport { tool, stock };');
      copyFileSync('sdk/typescript/core/test/assistant-types.mts', join(cwd, 'assistant-types.mts'));
      const coreGuide = readFileSync(join(cwd, 'node_modules/@agent-inside/core/README.md'), 'utf8');
      const lookup = coreGuide.match(/^```js\r?\n([\s\S]*?)^```/m)?.[1];
      assert.ok(lookup, 'Include a standalone lookup in the installed Core README');
      writeFileSync(join(cwd, 'lookup.mts'), lookup);
      writeFileSync(
        join(cwd, 'http.mts'),
        readFileSync('docs/typescript/http.md', 'utf8').split('```ts\n')[1].split('```')[0],
      );
      // Compile the invocation examples against the shipped API.
      copyFileSync('docs/typescript/invocation.mts', join(cwd, 'invocation.mts'));
      const snippet = readFileSync('docs/typescript/providers/README.md', 'utf8').match(
        /^```ts\r?\n([\s\S]*?)^```/m,
      )?.[1];
      assert.ok(snippet, 'Document the AI SDK provider in a TypeScript block');
      writeFileSync(join(cwd, 'provider.mts'), snippet);
    }
    if (name === 'shared') {
      for (const file of [
        'shared',
        'approval',
        'file-threads',
        'support/staff',
        'support/staff-tools',
        'support/inventory',
        'support/local-auth',
        'support/local-provider',
      ]) {
        const example = 'examples/typescript/' + file + '.mjs';
        mkdirSync(join(cwd, dirname(example)), { recursive: true });
        copyFileSync(example, join(cwd, example));
      }
      execFileSync(process.execPath, ['examples/typescript/approval.mjs'], { cwd, stdio: 'inherit' });
      const output = execFileSync(process.execPath, ['examples/typescript/shared.mjs'], {
        cwd,
        encoding: 'utf8',
      });
      assert.match(output, /Chat: red: 12 bottles\s+MCP: red: 12 bottles/);
      copyFileSync('test/typescript/shared.mts', join(cwd, 'shared.mts'));
      compile(
        cwd,
        '--exactOptionalPropertyTypes',
        '--skipLibCheck',
        '--declaration',
        '--emitDeclarationOnly',
        'shared.mts',
      );
      assert.doesNotMatch(readFileSync(join(cwd, 'shared.d.mts'), 'utf8'), /node_modules|core\/dist\//);
      continue;
    }
    const example = name === 'agent' ? 'example.mjs' : 'mcp.mjs';
    mkdirSync(join(cwd, 'support'), { recursive: true });
    for (const file of [
      example,
      'support/inventory.mjs',
      ...(name === 'agent' ? ['support/local-provider.mjs', 'server.mjs'] : []),
    ])
      copyFileSync('examples/typescript/' + file, join(cwd, file));
    if (name === 'mcp') {
      execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          "import assert from 'node:assert/strict'; assert.throws(() => import.meta.resolve('ai'), { code: 'ERR_MODULE_NOT_FOUND' });",
        ],
        { cwd },
      );
    }
    if (name === 'agent')
      execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
      import assert from 'node:assert/strict';
      import {inventoryAgent,handleInventory} from './server.mjs';
      import {inventory} from './support/inventory.mjs';
      import {localProvider} from './support/local-provider.mjs';
      const response=await handleInventory(inventoryAgent(localProvider),new Request('https://example.test',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({message:'red'})}),{tenantId:'shop',userId:'alice',inventory,canReadStock:true},{});
      assert.equal((await response.json()).data.text,'red: 12 bottles');
    `,
        ],
        { cwd },
      );
    const answer = execFileSync(process.execPath, [example], { cwd, encoding: 'utf8' });
    assert.match(answer, /\b12\b/);
    // Only the MCP fixture needs Auth for its bearer configuration.
    assert.ok(!existsSync(join(cwd, 'node_modules/@agent-inside/auth')));
    install(name === 'agent' ? pinned('@cloudflare/workers-types') : tarball('auth'));
    copyFileSync('test/typescript/' + name + '.mts', join(cwd, 'consumer.mts'));
    // AI SDK 6 fails its own declaration checks with exact optional properties.
    // Check all declarations in strict mode, then the consumer in exact mode as well.
    const modes =
      name === 'agent' ? [[], ['--exactOptionalPropertyTypes', '--skipLibCheck']] : [['--exactOptionalPropertyTypes']];
    const guides = name === 'agent' ? ['provider.mts', 'invocation.mts', 'first.mts', 'lookup.mts', 'http.mts'] : [];
    for (const flags of modes)
      compile(
        cwd,
        ...flags,
        '--declaration',
        '--emitDeclarationOnly',
        'consumer.mts',
        ...guides,
        ...(name === 'agent' && !flags.length
          ? ['assistant-types.mts', 'actions.mts', 'tables.mts', 'booking.mts', 'migration.mts', 'screen.mts']
          : []),
      );
    console.log(name + ' installed, executed and emitted declarations');
  }
  assert.equal(checked.size, packs.length);
  if (process.argv.includes('--keep-packs')) {
    const destination = mkdtempSync(join(tmpdir(), 'agent-inside-preview-'));
    for (const { filename } of packs) copyFileSync(join(root, filename), join(destination, filename));
    console.log('Verified tarballs in ' + destination);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
