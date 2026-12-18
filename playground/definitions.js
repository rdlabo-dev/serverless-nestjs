// Build only. Ask the SDK for the wire schemas without a listener, client or tool call.
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { createMcpServer } from '@agent-inside/mcp';
import { modules } from './python/mount.js';
import { demos } from './demos.js';

const definitions = {};
for (const [name, { tools }] of Object.entries(demos)) {
  const server = createMcpServer({ name, version: '1.0.0', tools });
  const request = new Request('https://example.invalid/mcp', {
    method: 'POST',
    headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  const response = await server.handle(request, {
    context: {},
    ...(name === 'shared' ? { permissions: ['inventory.read'] } : { allowedTools: Object.keys(tools) }),
  });
  const body = await response.text();
  const message = JSON.parse(body.match(/^data: *(.*)$/m)?.[1] ?? body);
  if (!response.ok || !message.result?.tools?.length) throw Error('Missing tool definitions for ' + name);
  definitions[name] = message.result.tools;
}
await writeFile(new URL('./src/definitions.json', import.meta.url), JSON.stringify(definitions, null, 2));

// Keep the Python previews independent of the TypeScript tool schemas.
const { pythonRuntime } = await import('./python-node.js');
const create = await pythonRuntime();
const python = {};
for (const [id, demo] of Object.entries(demos)) {
  const session = create(demo.source);
  try {
    python[id] = JSON.parse(await session.definitions());
  } finally {
    session.destroy();
  }
}
await writeFile(new URL('./src/python-definitions.json', import.meta.url), JSON.stringify(python));
await rm('src/agent_inside', { recursive: true, force: true });
await mkdir('src/agent_inside', { recursive: true });
for (const name of modules) {
  const file = name + '.py';
  await copyFile('../sdk/python/agent_inside/' + file, 'src/agent_inside/' + file);
}
