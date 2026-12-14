import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, resolve } from 'node:path';

// The consumer must resolve only the installed tarballs and their declared dependencies.
const root = mkdtempSync(join(tmpdir(), 'agent-inside-'));
const npm = (args, cwd) => execFileSync('npm', args, { cwd, encoding: 'utf8' });
const pinned = (name) => name + '@' + JSON.parse(readFileSync('node_modules/' + name + '/package.json')).version;
try {
  const packs = JSON.parse(npm(['pack', '--workspaces', '--ignore-scripts', '--json', '--pack-destination', root]));

  for (const name of ['client', 'mcp', 'agent', 'shared', 'nest']) {
    const cwd = join(root, name);
    mkdirSync(cwd);
    writeFileSync(join(cwd, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
    const selected = packs.filter((pkg) =>
      name === 'nest'
        ? ['@agent-inside/core', '@agent-inside/nestjs'].includes(pkg.name)
        : pkg.name !== '@agent-inside/nestjs',
    );
    const packages = selected
      .filter((pkg) =>
        name === 'client' ? pkg.name === '@agent-inside/core' : name !== 'agent' || pkg.name !== '@agent-inside/mcp',
      )
      .map(({ filename }) => join(root, filename));
    const peers =
      name === 'client' ? [] : ['zod', '@types/node', name === 'agent' ? 'ai' : '@modelcontextprotocol/client'];
    if (name === 'nest') peers.splice(0, peers.length, '@types/node', '@nestjs/common', '@nestjs/core', 'ai', 'zod');
    if (name === 'shared') peers.push('ai');
    if (name === 'agent') peers.push('@openrouter/ai-sdk-provider', '@openrouter/sdk');
    npm(
      ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline', ...packages, ...peers.map(pinned)],
      cwd,
    );
    if (name !== 'nest') {
      execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
        import assert from 'node:assert/strict';
        assert.throws(()=>import.meta.resolve('@nestjs/common'),{code:'ERR_MODULE_NOT_FOUND'});
      `,
        ],
        { cwd },
      );
    }
    if (name === 'nest') {
      copyFileSync('test/nest.mts', join(cwd, 'nest.mts'));
      execFileSync(
        process.execPath,
        [
          resolve('node_modules/typescript/bin/tsc'),
          '--strict',
          '--skipLibCheck',
          '--module',
          'nodenext',
          '--target',
          'es2022',
          '--noEmit',
          'nest.mts',
        ],
        { cwd, stdio: 'inherit' },
      );
      execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
        import assert from 'node:assert/strict';
        import {NestFactory} from '@nestjs/core';
        import {AGENT_INSIDE, AgentInsideModule} from '@agent-inside/nestjs';
        assert.throws(()=>import.meta.resolve('@agent-inside/mcp'),{code:'ERR_MODULE_NOT_FOUND'});
        const agent = { async run() {} };
        const app=await NestFactory.createApplicationContext(AgentInsideModule.forRoot({agent}),{logger:false,abortOnError:false});
        assert.equal(app.get(AGENT_INSIDE).agent,agent);
        await app.close();
      `,
        ],
        { cwd },
      );
      continue;
    }
    if (name === 'client') {
      execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
        import assert from 'node:assert/strict';
        import {createAgentClient} from '@agent-inside/core/client';
        for(const peer of ['ai','zod'])assert.throws(()=>import.meta.resolve(peer),{code:'ERR_MODULE_NOT_FOUND'});
        assert.equal(typeof createAgentClient,'function');
      `,
        ],
        { cwd },
      );
      writeFileSync(
        join(cwd, 'client.mts'),
        "import {createAgentClient} from '@agent-inside/core/client'; const client=createAgentClient({endpoint:'/chat'}); (await client.send('red')).text.toUpperCase();",
      );
      execFileSync(
        process.execPath,
        [
          resolve('node_modules/typescript/bin/tsc'),
          '--strict',
          '--skipLibCheck',
          'false',
          '--exactOptionalPropertyTypes',
          '--module',
          'nodenext',
          '--target',
          'es2022',
          '--noEmit',
          'client.mts',
        ],
        { cwd, stdio: 'inherit' },
      );
      continue;
    }
    if (name === 'shared') {
      for (const pkg of selected) {
        const base = join(cwd, 'node_modules', pkg.name);
        const files = new Set(pkg.files.map((entry) => entry.path));
        for (const file of files) {
          if (!file.endsWith('.map')) continue;
          const map = JSON.parse(readFileSync(join(base, file), 'utf8'));
          for (const source of map.sources)
            assert.ok(files.has(posix.join(posix.dirname(file), source)), pkg.name + ' missing source for ' + file);
        }
      }
    }
    if (name === 'agent') {
      const first = readFileSync('README.md', 'utf8')
        .split('## First conversation')[1]
        .split('```js\n')[1]
        .split('```')[0];
      assert.match(first, /openRouter\(key\)/);
      writeFileSync(join(cwd, 'first.mts'), first);
      assert.ok(first.includes('const first = await'));
      // Construct the documented connection without sending a prompt.
      execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          'globalThis.fetch=()=>{throw Error("Offline example")};\n' + first.split('const first = await')[0],
        ],
        { cwd, env: { ...process.env, OPENROUTER_API_KEY: 'offline' } },
      );
      writeFileSync(join(cwd, 'http.mts'), readFileSync('docs/http.md', 'utf8').split('```ts\n')[1].split('```')[0]);
      // Compile the invocation examples against the shipped API.
      copyFileSync('docs/invocation.mts', join(cwd, 'invocation.mts'));
      const snippet = readFileSync('docs/providers/README.md', 'utf8')
        .split('## AI SDK')[1]
        .split('```ts\n')[1]
        .split('```')[0];
      assert.match(snippet, /createAgent/);
      writeFileSync(join(cwd, 'provider.mts'), snippet);
    }
    if (name === 'shared') {
      for (const dir of ['examples/support', 'test', 'packages/core/test']) mkdirSync(join(cwd, dir), { recursive: true });
      for (const file of [
        'README.md',
        'test/shared.test.mjs',
        'packages/core/test/action-fixture.mjs',
        ...['shared', 'playground', 'support/trace', 'support/staff', 'support/staff-tools', 'screen', 'support/inventory', 'support/local-auth', 'support/local-provider'].map(
          (name) => 'examples/' + name + '.mjs',
        ),
      ])
        copyFileSync(file, join(cwd, file));
      execFileSync(process.execPath, ['--test', 'test/shared.test.mjs'], { cwd, stdio: 'inherit' });
      copyFileSync('test/shared.mts', join(cwd, 'shared.mts'));
      execFileSync(
        process.execPath,
        [
          resolve('node_modules/typescript/bin/tsc'),
          '--strict',
          '--module',
          'nodenext',
          '--target',
          'es2022',
          '--exactOptionalPropertyTypes',
          '--skipLibCheck',
          '--declaration',
          '--emitDeclarationOnly',
          'shared.mts',
        ],
        { cwd, stdio: 'inherit' },
      );
      continue;
    }
    const example = name === 'agent' ? 'example.mjs' : 'mcp.mjs';
    mkdirSync(join(cwd, 'support'), { recursive: true });
    for (const file of [example, 'support/inventory.mjs', ...(name === 'agent' ? ['support/local-provider.mjs', 'server.mjs'] : [])])
      copyFileSync('examples/' + file, join(cwd, file));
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
      const response=await handleInventory(inventoryAgent(localProvider),new Request('https://example.test',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({message:'red'})}),{tenantId:'shop',userId:'alice',inventory,allowedTools:['stock']},{});
      assert.equal((await response.json()).text,'red: 12 bottles');
    `,
        ],
        { cwd },
      );
    const answer = execFileSync(process.execPath, [example], { cwd, encoding: 'utf8' });
    assert.match(answer, /\b12\b/);
    copyFileSync('test/' + name + '.mts', join(cwd, 'consumer.mts'));
    // AI SDK 6 fails its own declaration checks with exact optional properties.
    // Check all declarations in strict mode, then the consumer in exact mode as well.
    const modes =
      name === 'agent' ? [[], ['--exactOptionalPropertyTypes', '--skipLibCheck']] : [['--exactOptionalPropertyTypes']];
    for (const flags of modes)
      execFileSync(
        process.execPath,
        [
          resolve('node_modules/typescript/bin/tsc'),
          '--strict',
          ...flags,
          '--module',
          'nodenext',
          '--target',
          'es2022',
          '--declaration',
          '--emitDeclarationOnly',
          'consumer.mts',
          ...(name === 'agent' ? ['provider.mts', 'invocation.mts', 'first.mts', 'http.mts'] : []),
        ],
        { cwd, stdio: 'inherit' },
      );
    console.log(name + ' installed, executed and emitted declarations');
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
