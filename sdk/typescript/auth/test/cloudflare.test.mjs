import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, randomBytes } from 'node:crypto';
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { Miniflare } from 'miniflare';
import { fileURLToPath } from 'node:url';

for (const mode of ['legacy', 'limited'])
  test('Workers OAuth Provider issues and refreshes a ' + mode + ' grant in workerd', async t => {
    const { origin, fetch, mf } = await worker(t, './worker.mjs');
    const resource = origin + '/mcp';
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
          state: mode,
        }),
    );
    const code = new URL(consent.headers.get('location')).searchParams.get('code');
    assert.ok(code);
    async function token(fields) {
      const response = await fetch('/token', {
        method: 'POST',
        body: new URLSearchParams({ client_id, resource, ...fields }),
      });
      const result = await response.json();
      assert.equal(response.status, 200, result.error_description);
      return result;
    }
    const initial = await token({ grant_type: 'authorization_code', code, code_verifier, redirect_uri });
    const next = await token({ grant_type: 'refresh_token', refresh_token: initial.refresh_token });
    const selection = mode === 'legacy' ? { restriction: 'limited' } : {};
    async function issue(bearer, scopes, selected = selection) {
      return fetch('/mcp/tokens', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + bearer, 'content-type': 'application/json' },
        body: JSON.stringify({ label: 'inventory', expiresAt: Date.now() + 60000, scopes, ...selected }),
      });
    }
    assert.equal((await issue(next.access_token, ['mcp.access', 'inventory.write'])).status, 403);
    assert.equal((await issue(next.access_token, ['inventory.read'])).status, 403);
    if (mode === 'legacy')
      assert.equal((await issue(next.access_token, ['mcp.access', 'inventory.read'], {})).status, 403);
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
          async fetch(url, init) {
            const response = await mf.dispatchFetch(String(url), init);
            return new Response(response.body, { status: response.status, headers: response.headers });
          },
        }),
      );
      assert.deepEqual(
        (await client.listTools()).tools.map(tool => tool.name),
        ['stock'],
      );
      const call = await client.callTool({ name: 'stock', arguments: {} });
      assert.deepEqual(JSON.parse(call.content[0].text), {
        user: 'alice',
        tenant: mode === 'legacy' && credential === next.access_token ? 'shop' : 'limited',
      });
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
    const afterRevocation = await fetch('/mcp', {
      headers: { authorization: 'Bearer ' + next.access_token },
    });
    assert.equal(afterRevocation.status, 401);
    assert.equal((await fetch('/test-revoke', { method: 'POST' })).status, 204);
    const child = await fetch('/mcp', { headers: { authorization: 'Bearer ' + secret } });
    assert.equal(child.status, 401);
  });

async function worker(t, entry) {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL(entry, import.meta.url))],
    bundle: true,
    conditions: ['workerd'],
    external: ['cloudflare:workers', '*.wasm'],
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
            modules: {
              'worker.mjs': { type: 'esm', contents: bundle.outputFiles[0].text },
              'turn.wasm': {
                type: 'wasm',
                contents: readFileSync(new URL('../../core/turn.wasm', import.meta.url)),
              },
            },
          },
          env: { OAUTH_KV: { type: 'kv', id: 'OAUTH_KV' } },
        },
      },
    ],
  });
  t.after(() => mf.dispose());
  const origin = 'https://shop.example';
  const fetch = (path, init = {}) => mf.dispatchFetch(origin + path, { redirect: 'manual', ...init });
  return { origin, fetch, mf };
}

test('the app owns consent and single-use approvals, bearer credentials cannot manage them', async t => {
  const { origin, fetch } = await worker(t, './workspace-worker.mjs');
  const path = '/mcp/workspace/',
    resource = origin + path;
  function call(secret, input) {
    return fetch(path, {
      headers: { authorization: 'Bearer ' + secret, 'test-restricted': '1' },
      ...(input && { method: 'POST', body: JSON.stringify(input) }),
    });
  }
  function manage(body, extra = {}) {
    return fetch('/user/mcp', {
      headers: { 'test-session': 'alice', 'content-type': 'application/json', ...extra },
      ...(body && { method: 'POST', body: JSON.stringify(body) }),
    });
  }
  const settings = await (await manage()).json();
  for (const restriction of [undefined, 'invalid']) {
    assert.equal(
      (
        await manage(
          { action: 'issue', requestId: crypto.randomUUID(), write: false, label: 'test', restriction },
          { 'test-restricted': '1' },
        )
      ).status,
      400,
    );
  }
  assert.equal(settings.endpoint, resource);
  assert.deepEqual(settings.tokenOptions.lifetimes, [7, 30, 90, 'never']);
  assert.equal(settings.tokenOptions.canWrite, true);
  for (const scope of ['viewer', 'reader']) {
    const headers = { 'test-session': 'alice', 'test-scope': scope, 'content-type': 'application/json' };
    const { tokenOptions } = await (await fetch('/user/mcp', { headers })).json();
    if (scope === 'viewer') assert.equal(tokenOptions, null);
    else assert.equal(tokenOptions.canWrite, false);
    const result = await fetch('/user/mcp', {
      headers,
      method: 'POST',
      body: JSON.stringify({
        action: 'issue',
        requestId: crypto.randomUUID(),
        label: 'stale',
        write: scope === 'reader',
        lifetime: 30,
      }),
    });
    assert.equal(result.status, 403);
  }
  const once = {
    action: 'issue',
    requestId: crypto.randomUUID(),
    label: 'one',
    write: false,
    lifetime: 'never',
  };
  const replies = await Promise.all([manage(once), manage(once)]);
  assert.deepEqual(replies.map(r => r.status).sort(), [200, 409]);
  const created = await replies.find(r => r.ok).json();
  assert.equal((await (await manage()).json()).tokens.filter(t => t.label === 'one').length, 1);
  assert.equal((await manage({ action: 'revokeToken', id: created.id }, { 'test-invalid': '1' })).status, 200);
  assert.equal((await manage(once)).status, 409);
  const issuePersonal = lifetime =>
    manage({ action: 'issue', requestId: crypto.randomUUID(), label: 'read', write: false, lifetime });
  for (const invalid of [null, 0, 91, '7', false]) assert.equal((await issuePersonal(invalid)).status, 400);
  for (const lifetime of [7, 30, 90, 'never']) {
    const start = Date.now();
    const token = await (await issuePersonal(lifetime)).json();
    const record = (await (await manage()).json()).tokens.find(row => row.id === token.id);
    if (lifetime === 'never') assert.equal(record.expiresAt, null);
    else
      assert.ok(
        record.expiresAt >= start + lifetime * 86400000 && record.expiresAt <= Date.now() + lifetime * 86400000,
      );
    assert.equal((await call(token.secret)).status, 200);
    await manage({ action: 'revokeToken', id: token.id });
    assert.notEqual((await call(token.secret)).status, 200);
  }
  const { secret } = await (
    await manage({ action: 'issue', requestId: crypto.randomUUID(), write: true, label: 'test' })
  ).json();
  assert.ok(secret.startsWith('ai_pat_'));
  assert.equal((await fetch('/user/mcp', { headers: { authorization: 'Bearer ' + secret } })).status, 401);
  assert.equal((await call(secret)).status, 200);
  const input = { qty: 2 };
  assert.deepEqual(await (await call(secret, input)).json(), { approved: false });
  const { pending } = await (await manage()).json();
  assert.equal(pending.length, 1);
  const rejoined = { 'test-session': 'alice', 'test-membership': '2', 'content-type': 'application/json' };
  const changed = await (await fetch('/user/mcp', { headers: rejoined })).json();
  assert.deepEqual(changed.pending, []);
  assert.deepEqual(changed.tokens, []);
  const stale = await fetch('/user/mcp', {
    method: 'POST',
    headers: rejoined,
    body: JSON.stringify({ action: 'approve', id: pending[0].id }),
  });
  assert.equal(stale.status, 403);
  assert.deepEqual(Object.keys(pending[0]).sort(), ['client', 'description', 'expiresAt', 'id', 'input', 'name']);
  const other = { 'test-session': 'alice', 'test-scope': 'another', 'content-type': 'application/json' };
  assert.deepEqual((await (await fetch('/user/mcp', { headers: other })).json()).pending, []);
  assert.equal(
    (
      await fetch('/user/mcp', {
        method: 'POST',
        headers: other,
        body: JSON.stringify({ action: 'approve', id: pending[0].id }),
      })
    ).status,
    403,
  );
  assert.equal((await manage({ action: 'approve', id: pending[0].id })).status, 200);
  assert.deepEqual(await (await call(secret, { qty: 3 })).json(), { approved: false });
  assert.deepEqual(await (await call(secret, input)).json(), { approved: true });
  assert.deepEqual(await (await call(secret, input)).json(), { approved: false });
  const { tokens } = await (await manage()).json();
  assert.equal(tokens[0].secret, undefined);
  await manage({ action: 'revokeToken', id: tokens[0].id });
  assert.equal((await call(secret)).status, 401);
  const redirect_uri = 'https://client.example/callback';
  const registration = await fetch('/oauth/register', {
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
    '/oauth/authorize?' +
      new URLSearchParams({
        client_id,
        redirect_uri,
        resource,
        scope: 'workspace.read workspace.write tokens.issue',
        response_type: 'code',
        code_challenge,
        code_challenge_method: 'S256',
        state: 'test',
      }),
  );
  const query = decodeURIComponent(new URL(consent.headers.get('location')).hash.slice(1));
  const specific = query.replace('workspace.read', 'workspace.read+catalog.read');
  assert.equal((await manage({ action: 'describe', query: specific })).status, 403);
  const requested = await manage({ action: 'describe', query: specific }, { 'test-restricted': '1' });
  assert.ok((await requested.json()).scope.includes('catalog.read'));
  const description = await (await manage({ action: 'describe', query })).json();
  assert.equal(description.redirectUri, redirect_uri);
  assert.equal((await manage({ action: 'allow', query: query + '&resource=https://other.example' })).status, 400);
  const denied = await (await manage({ action: 'deny', query }, { 'test-invalid': '1' })).json();
  assert.equal(new URL(denied.redirectTo).searchParams.get('error'), 'access_denied');
  const { redirectTo } = await (
    await manage({ action: 'allow', query: specific, restriction: 'inventory' }, { 'test-restricted': '1' })
  ).json();
  const code = new URL(redirectTo).searchParams.get('code');
  async function token(fields) {
    const response = await fetch('/oauth/token', {
      method: 'POST',
      body: new URLSearchParams({ client_id, resource, ...fields }),
    });
    const result = await response.json();
    assert.equal(response.status, 200, result.error_description);
    return result;
  }
  const initial = await token({ grant_type: 'authorization_code', code, code_verifier, redirect_uri });
  function challenge(secret, name) {
    return fetch(path, {
      headers: {
        authorization: 'Bearer ' + secret,
        'test-restricted': '1',
        'test-step-up': name,
      },
    });
  }
  const missing = await challenge(initial.access_token, 'details');
  assert.equal(missing.status, 403);
  assert.match(
    missing.headers.get('www-authenticate'),
    /Bearer error="insufficient_scope", scope="workspace.read catalog.detail", resource_metadata="https:/,
  );
  assert.equal((await challenge(initial.access_token, 'list')).status, 404);
  assert.equal((await challenge(initial.access_token, 'private')).status, 404);
  // A real MCP call cannot dispatch until both consent and the exact app approval exist.
  let bearer = initial.access_token,
    challengeHeader;
  const client = new Client({ name: 'app', version: '1' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });
  t.after(() => client.close());
  await client.connect(
    new StreamableHTTPClientTransport(new URL(resource), {
      async fetch(_, init) {
        const headers = new Headers(init.headers);
        headers.set('authorization', 'Bearer ' + bearer);
        headers.set('test-restricted', '1');
        headers.set('test-catalog', '1');
        const response = await fetch(path, { ...init, headers });
        if (response.status === 403) challengeHeader = response.headers.get('www-authenticate');
        return new Response(response.body, { status: response.status, headers: response.headers });
      },
    }),
  );
  const inputToReserve = { sku: 'red', qty: 2 };
  const reserve = () => client.callTool({ name: 'reserve', arguments: inputToReserve });
  async function writes() {
    return (
      await fetch(path, {
        headers: {
          authorization: 'Bearer ' + bearer,
          'test-restricted': '1',
          'test-writes': '1',
        },
      })
    ).json();
  }
  await assert.rejects(reserve());
  assert.match(challengeHeader, /scope="workspace.read workspace.write catalog.detail"/);
  assert.deepEqual(await writes(), []);
  const upgrade = specific.replace('catalog.read', 'catalog.read+catalog.detail');
  const allowed = await manage(
    { action: 'allow', query: upgrade, restriction: 'inventory' },
    { 'test-restricted': '1' },
  );
  const upgradeCode = new URL((await allowed.json()).redirectTo).searchParams.get('code');
  const upgraded = await token({
    grant_type: 'authorization_code',
    code: upgradeCode,
    code_verifier,
    redirect_uri,
  });
  bearer = upgraded.access_token;
  assert.equal((await reserve()).structuredContent.status, 'confirmation_required');
  assert.deepEqual(await writes(), []);
  const pendingOrder = (await (await manage()).json()).pending.find(p => p.input.sku === 'red');
  assert.deepEqual(pendingOrder.input, inputToReserve);
  assert.equal((await manage({ action: 'approve', id: pendingOrder.id })).status, 200);
  assert.equal((await reserve()).structuredContent.status, 'completed');
  assert.deepEqual(await writes(), [inputToReserve]);

  const selection = { qty: 4, target: { id: 10, sku: 'red' } };
  assert.deepEqual(await (await call(bearer, selection)).json(), { approved: false });
  const item = (await (await manage()).json()).pending.find(p => p.input.qty === 4);
  assert.equal(item.description, 'Reserve stock');
  assert.equal((await manage({ action: 'approve', id: item.id })).status, 200);
  const otherKey = await (
    await manage({ action: 'issue', requestId: crypto.randomUUID(), write: true, label: 'second' })
  ).json();
  assert.deepEqual(await (await call(otherKey.secret, selection)).json(), { approved: false });
  const next = await token({ grant_type: 'refresh_token', refresh_token: upgraded.refresh_token });
  assert.equal((await call(next.access_token)).status, 200);
  assert.deepEqual(await (await call(next.access_token, { target: { sku: 'red', id: 10 }, qty: 4 })).json(), {
    approved: true,
  });
  assert.deepEqual(await (await call(next.access_token, selection)).json(), { approved: false });
  const delegated = await fetch('/mcp/workspace/tokens', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + next.access_token,
      'content-type': 'application/json',
      'test-restricted': '1',
    },
    body: JSON.stringify({ label: 'delegated', expiresAt: Date.now() + 60000, scopes: ['workspace.read'] }),
  });
  assert.equal(delegated.status, 201);
  const child = await delegated.json();
  assert.ok(next.scope.split(' ').includes('catalog.read'));
  assert.equal((await (await call(child.secret)).json()).restriction, 'inventory');
  assert.equal((await (await call(next.access_token)).json()).restriction, 'inventory');
  assert.equal((await (await manage()).json()).grants[0].restriction, 'inventory');
  const pat = await (
    await manage(
      {
        action: 'issue',
        requestId: crypto.randomUUID(),
        write: false,
        label: 'limited',
        scopes: ['workspace.read', 'catalog.read'],
        restriction: 'inventory',
      },
      { 'test-restricted': '1' },
    )
  ).json();
  assert.equal((await (await call(pat.secret)).json()).restriction, 'inventory');
  const { grants, tokens: issuedTokens } = await (await manage()).json();
  assert.equal((await challenge(pat.secret, 'details')).status, 404);
  assert.equal((await challenge(child.secret, 'details')).status, 404);
  assert.deepEqual(issuedTokens.find(t => t.label === 'limited').scopes, ['workspace.read', 'catalog.read']);
  for (const scopes of [
    ['catalog.read'],
    ['workspace.read', 'unknown'],
    ['workspace.read', 'tokens.issue'],
    ['workspace.read', 'workspace.write'],
    ['workspace.read', 'workspace.read'],
    'workspace.read',
  ]) {
    const denied = await manage(
      {
        action: 'issue',
        requestId: crypto.randomUUID(),
        label: 'invalid',
        restriction: 'inventory',
        write: false,
        scopes,
      },
      { 'test-restricted': '1' },
    );
    assert.equal(denied.status, 400);
  }
  assert.equal((await manage({ action: 'revokeGrant', id: grants[0].id }, { 'test-invalid': '1' })).status, 200);
  assert.equal((await call(next.access_token)).status, 401);
  assert.equal((await call(child.secret)).status, 401);
});

test('workspace records successful token use at dispatch without losing completed operations', async t => {
  const { fetch } = await worker(t, './workspace-worker.mjs');
  function manage(body) {
    return fetch('/user/mcp', {
      headers: { 'test-session': 'alice', 'test-short': '1', 'content-type': 'application/json' },
      ...(body && { method: 'POST', body: JSON.stringify(body) }),
    });
  }
  function issue(lifetime) {
    return manage({
      action: 'issue',
      requestId: crypto.randomUUID(),
      write: false,
      label: 'reader',
      lifetime,
    });
  }
  const settings = async () => (await manage()).json();
  assert.equal((await issue(90)).status, 400);
  const before = Date.now();
  const { id, secret } = await (await issue(0.25)).json();
  const record = async () => (await settings()).tokens.find(token => token.id === id);
  const { expiresAt } = await record();
  assert.ok(expiresAt >= before + 21600000 && expiresAt <= Date.now() + 21600000);
  function use(mode) {
    return fetch('/mcp/workspace/', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + secret, 'test-operation': mode },
    });
  }
  for (const mode of ['throw', 'reject', 'slow']) {
    const response = await use(mode);
    assert.equal(response.status, 201, mode);
    const { started } = await response.json();
    const { lastUsedAt } = await record();
    if (mode === 'slow') assert.ok(lastUsedAt >= before && lastUsedAt <= started);
    else assert.equal(lastUsedAt, undefined);
  }
  await manage({ action: 'revokeToken', id });
  assert.equal(await record(), undefined);
  assert.equal((await use('record')).status, 401);

  const issuedAt = Date.now();
  const second = await (await issue()).json();
  const latest = async () => (await settings()).tokens.find(token => token.id === second.id);
  const defaultExpiry = (await latest()).expiresAt;
  assert.ok(defaultExpiry >= issuedAt + 2 * 86400000 && defaultExpiry <= Date.now() + 2 * 86400000);
  function expire() {
    return fetch('/mcp/workspace/', {
      headers: { authorization: 'Bearer ' + second.secret, 'test-operation': 'expire' },
    });
  }
  assert.equal((await expire()).status, 201);
  assert.ok((await latest()).expiresAt <= Date.now());
  assert.equal((await expire()).status, 401);
  assert.ok(await latest());
});
