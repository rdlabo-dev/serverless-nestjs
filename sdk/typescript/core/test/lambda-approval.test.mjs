import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const worker = fileURLToPath(new URL('./lambda-approval.mjs', import.meta.url));

test('Lambda cold starts isolate approvals by tenant, user and grants and write once across parallel resumes', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'lambda-approval-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const ledger = join(directory, 'writes');
  await writeFile(ledger, '');
  const owner = { userId: 'alice', tenantId: 'east', scopeId: 'shop' };
  // API Gateway REST proxy events, with identity from a trusted test authorizer.
  async function invoke(path, body, authorizer = owner) {
    const event = {
      path,
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json' },
      requestContext: { authorizer },
      body: JSON.stringify(body),
      isBase64Encoded: false,
    };
    const { stdout } = await execute(process.execPath, [worker, directory, JSON.stringify(event)]);
    const result = JSON.parse(stdout);
    return { status: result.statusCode, ...JSON.parse(result.body) };
  }
  const grants = join(directory, 'permissions');
  await writeFile(grants, '["reserve"]');
  const first = await invoke('/chat', { message: 'Reserve red' });
  assert.equal(first.status, 200);
  const { threadId, interrupt } = first.meta;
  assert.equal(interrupt.summary, 'Reserve red');
  const decision = { threadId, interruptId: interrupt.interruptId, approved: true };
  for (const change of [{ tenantId: 'west' }, { userId: 'bob' }]) {
    const denied = await invoke('/resume', decision, { ...owner, ...change });
    assert.equal(denied.status, 404);
    assert.equal(denied.code, 'thread_not_found');
  }
  await writeFile(grants, '[]');
  assert.equal((await invoke('/resume', decision)).code, 'thread_not_found');
  assert.equal(await readFile(ledger, 'utf8'), '');

  await writeFile(grants, '["reserve"]');
  const responses = await Promise.all([invoke('/resume', decision), invoke('/resume', decision)]);
  for (const result of responses) {
    assert.equal(result.status, 200);
    assert.equal(result.data.text, 'Action completed.');
    assert.equal(result.meta.usage.totalTokens, 0);
  }
  const writes = (await readFile(ledger, 'utf8'))
    .trim()
    .split('\n')
    .map(line => JSON.parse(line));
  assert.deepEqual(writes, [{ ...owner, sku: 'red', expectedVersion: 'v1', idempotencyKey: decision.interruptId }]);
});
