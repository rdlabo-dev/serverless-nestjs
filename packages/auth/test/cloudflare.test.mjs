import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, randomBytes } from 'node:crypto';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { fileURLToPath } from 'node:url';

test('Workers OAuth Provider discovers, issues and refreshes a scoped grant in workerd', async (t) => {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('./worker.mjs', import.meta.url))],
    bundle: true,
    external: ['cloudflare:workers'],
    format: 'esm',
    write: false,
  });
  const mf = new Miniflare({
    telemetry: { enabled: false },
    workers: [
      {
        config: {
          name: 'shop',
          compatibilityDate: '2026-06-01',
          compatibilityFlags: ['global_fetch_strictly_public'],
          manifest: {
            mainModule: 'worker.mjs',
            modules: { 'worker.mjs': { type: 'esm', contents: bundle.outputFiles[0].text } },
          },
          env: { OAUTH_KV: { type: 'kv', id: 'OAUTH_KV' } },
        },
      },
    ],
  });
  t.after(() => mf.dispose());
  const origin = 'https://shop.example';
  const resource = origin + '/mcp';
  const fetch = (path, init = {}) => mf.dispatchFetch(origin + path, { redirect: 'manual', ...init });
  const unauthenticated = await fetch('/mcp');
  assert.equal(unauthenticated.status, 401);
  assert.match(unauthenticated.headers.get('www-authenticate'), /resource_metadata/);
  assert.equal((await (await fetch('/.well-known/oauth-protected-resource/mcp')).json()).resource, resource);
  const metadata = await (await fetch('/.well-known/oauth-authorization-server')).json();
  assert.equal(metadata.token_endpoint, origin + '/token');
  const redirect_uri = 'https://client.example/callback';
  const registration = await fetch('/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      redirect_uris: [redirect_uri],
      token_endpoint_auth_method: 'none',
      client_name: 'test',
      grant_types: ['authorization_code', 'refresh_token'],
    }),
  });
  const { client_id } = await registration.json();
  assert.ok(client_id);
  const code_verifier = randomBytes(40).toString('base64url');
  const code_challenge = createHash('sha256').update(code_verifier).digest('base64url');
  const consent = await fetch(
    '/authorize?' +
      new URLSearchParams({
        client_id,
        redirect_uri,
        resource,
        scope: 'mcp.access inventory.read tokens.issue',
        response_type: 'code',
        code_challenge,
        code_challenge_method: 'S256',
        state: 'test',
      }),
  );
  const code = new URL(consent.headers.get('location')).searchParams.get('code');
  assert.ok(code);
  const token = async (fields) => {
    const response = await fetch('/token', {
      method: 'POST',
      body: new URLSearchParams({ client_id, resource, ...fields }),
    });
    const result = await response.json();
    assert.equal(response.status, 200, result.error_description);
    return result;
  };
  const initial = await token({ grant_type: 'authorization_code', code, code_verifier, redirect_uri });
  const next = await token({ grant_type: 'refresh_token', refresh_token: initial.refresh_token });
  async function issue(bearer, scopes) {
    return fetch('/mcp/tokens', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + bearer, 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'inventory', expiresAt: Date.now() + 60000, scopes }),
    });
  }
  assert.equal((await issue(next.access_token, ['mcp.access', 'inventory.write'])).status, 403);
  assert.equal((await issue(next.access_token, ['inventory.read'])).status, 403);
  const delegated = await issue(next.access_token, ['mcp.access', 'inventory.read']);
  assert.equal(delegated.status, 201, delegated.status === 201 ? '' : await delegated.text());
  const { secret } = await delegated.json();
  assert.equal((await issue(secret, ['mcp.access', 'inventory.read'])).status, 403);
  for (const credential of [next.access_token, secret]) {
    const client = new Client({ name: 'app', version: '1' }, { versionNegotiation: { mode: 'legacy' } });
    t.after(() => client.close());
    await client.connect(
      new StreamableHTTPClientTransport(new URL(resource), {
        requestInit: { headers: { authorization: 'Bearer ' + credential } },
        fetch: async (url, init) => {
          const response = await mf.dispatchFetch(String(url), init);
          return new Response(response.body, { status: response.status, headers: response.headers });
        },
      }),
    );
    assert.deepEqual(
      (await client.listTools()).tools.map((tool) => tool.name),
      ['stock'],
    );
    const call = await client.callTool({ name: 'stock', arguments: {} });
    assert.deepEqual(JSON.parse(call.content[0].text), { user: 'alice', tenant: 'shop' });
    await assert.rejects(client.callTool({ name: 'reserve', arguments: {} }));
  }
  const kv = await mf.getKVNamespace('OAUTH_KV');
  await kv.put('membership', '2');
  for (const credential of [next.access_token, secret]) {
    const stale = await fetch('/mcp', { headers: { authorization: 'Bearer ' + credential } });
    assert.equal(stale.status, 403);
  }
  assert.equal((await issue(next.access_token, ['mcp.access', 'inventory.read'])).status, 403);
  await kv.delete('membership');
  await kv.put('test-store-failure', 'true');
  const failure = await fetch('/mcp', { headers: { authorization: 'Bearer ' + secret } });
  assert.equal(failure.status, 503);
  assert.deepEqual(await failure.json(), {
    error: 'temporarily_unavailable',
    error_description: 'Authorization unavailable',
  });
  await kv.delete('test-store-failure');
  await kv.put('test-policy-failure', 'true');
  const unavailable = await fetch('/mcp', { headers: { authorization: 'Bearer ' + next.access_token } });
  assert.equal(unavailable.status, 503);
  assert.equal(await unavailable.text(), 'Authorization unavailable');

  await kv.delete('test-policy-failure');
  const revoked = await fetch('/token', {
    method: 'POST',
    body: new URLSearchParams({ client_id, token: next.access_token, token_type_hint: 'access_token' }),
  });
  assert.equal(revoked.status, 200);
  const afterRevocation = await fetch('/mcp', { headers: { authorization: 'Bearer ' + next.access_token } });
  assert.equal(afterRevocation.status, 401);
  assert.equal((await fetch('/test-revoke', { method: 'POST' })).status, 204);
  const child = await fetch('/mcp', { headers: { authorization: 'Bearer ' + secret } });
  assert.equal(child.status, 401);
});
