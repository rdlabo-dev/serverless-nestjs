import assert from 'node:assert/strict';
import test from 'node:test';
import { definePermissions } from '@agent-inside/core/tools';
import { createAuth } from '@agent-inside/auth';
import { workspaceRoutes } from '@agent-inside/auth/client';
import { createWorkspaceHandler } from '@agent-inside/auth/workspace';

const principal = { userId: 'alice', tenantId: 'shop', scopeId: 'paris' };
const resource = 'https://example.com/mcp';
function fixture() {
  const rows = new Map();
  const storage = {
    async put(record) {
      rows.set(record.id, record);
    },
    async get(id) {
      return rows.get(id);
    },
    async list() {
      return [...rows.values()];
    },
    async delete(id) {
      rows.delete(id);
    },
  };
  const authorize = async (owner) => ({
    context: owner,
    permissions: ['inventory.read', 'inventory.write', 'tokens.issue'],
    accessVersion: '1',
  });
  return { rows, storage, authorize, auth: createAuth({ resource, storage, authorize }) };
}
const request = (secret, url = resource) =>
  new Request(url, { headers: { Authorization: 'Bearer ' + secret } });
const input = { principal, scopes: ['inventory.read'], label: 'desk', expiresAt: Date.now() + 60000 };

test('personal tokens bind the owner, resource, expiration and original grants', async () => {
  const { auth, storage, rows, authorize } = fixture();
  const { secret, id } = await auth.tokens.issue(input);
  assert.equal(JSON.stringify([...rows.values()]).includes(secret), false);
  assert.equal((await auth.tokens.list({ ...principal, scopeId: 'london' })).length, 0);
  assert.equal((await auth.tokens.list(principal))[0].id, id);
  await auth.tokens.revoke({ ...principal, scopeId: 'london' }, id);
  assert.deepEqual(await auth.authenticate(request(secret)), {
    context: principal,
    permissions: ['inventory.read'],
  });
  const other = resource + '/other';
  const second = createAuth({ resource: other, storage, authorize });
  assert.equal((await second.authenticate(request(secret, other))).status, 401);
  assert.equal((await auth.authenticate(request(secret, other))).status, 401);
  rows.get(id).expiresAt = Date.now() - 1;
  assert.equal((await auth.authenticate(request(secret))).status, 401);
  await auth.tokens.revoke(principal, id);
  assert.equal(rows.size, 0);
  await assert.rejects(auth.tokens.issue({ ...input, expiresAt: 1 }));
});

test('workspace routes include the exact metadata path advertised in the OAuth challenge', async () => {
  for (const [path, expected] of [
    ['/', '/.well-known/oauth-protected-resource'],
    ['/mcp', '/.well-known/oauth-protected-resource/mcp'],
    ['/mcp/', '/.well-known/oauth-protected-resource/mcp/'],
  ]) {
    const resource = 'https://example.com' + path;
    const auth = createAuth({
      resource,
      oauth: { issuer: 'https://issuer.example', verify: async () => null },
      authorize: async () => null,
    });
    const response = await auth.authenticate(new Request(resource));
    assert.equal(
      response.headers.get('www-authenticate'),
      'Bearer resource_metadata="https://example.com' + expected + '"',
    );
    assert.equal(workspaceRoutes(resource).resourceMetadata, expected);
    const handler = createWorkspaceHandler({
      resource,
      managementPath: '/manage',
      consentPage: 'https://example.com/consent',
      mcp: { authorization: 'catalog', handle: async () => new Response() },
    });
    assert.ok(handler.paths.includes(expected));
  }
});

test('OAuth discovery and verifier delegation fail closed on unknown or revoked subjects', async () => {
  const issuer = 'https://issuer.example';
  const auth = createAuth({
    resource,
    oauth: {
      issuer,
      async verify(token, audience) {
        assert.equal(audience, resource);
        if (token === 'error') throw Error('private');
        if (token === 'expired') return { principal, credentialVersion: '1', scopes: [], expiresAt: 1 };
        return token === 'ai_pat_opaque'
          ? { principal, credentialVersion: '1', scopes: ['inventory.read'] }
          : null;
      },
    },
    authorize: async () => null,
  });
  assert.deepEqual(await auth.metadata().json(), {
    resource,
    authorization_servers: [issuer],
    bearer_methods_supported: ['header'],
  });
  assert.equal((await auth.authenticate(new Request(resource))).status, 401);
  const malformed = await auth.authenticate(request('one two'));
  assert.equal(malformed.status, 400);
  assert.match(malformed.headers.get('www-authenticate'), /invalid_request/);
  const response = await auth.authenticate(request('unknown'));
  assert.equal(response.status, 401);
  assert.equal(
    response.headers.get('www-authenticate'),
    'Bearer resource_metadata="https://example.com/.well-known/oauth-protected-resource/mcp"',
  );
  const expired = await auth.authenticate(request('expired'));
  assert.equal(expired.status, 401);
  assert.equal(expired.headers.get('www-authenticate'), response.headers.get('www-authenticate'));
  assert.equal((await auth.authenticate(request('ai_pat_opaque'))).status, 403);
  assert.equal((await auth.authenticate(request('error'))).status, 503);
});

test('delegation requires live consent and current access, and cannot escape the parent grant', async () => {
  const { storage, rows } = fixture();
  const all = ['tokens.issue', 'inventory.read', 'inventory.write'];
  let accessVersion = '1';
  let permissions = all,
    scopes = all.slice(0, 2),
    active = scopes;
  const expiresAt = Date.now() + 300000;
  const auth = createAuth({
    resource,
    storage,
    oauth: {
      issuer: 'https://issuer.example',
      verify: async (bearer) =>
        bearer === 'valid'
          ? { principal, credentialVersion: '1', expiresAt, clientId: 'client', grantId: 'grant', scopes }
          : null,
    },
    authorize: async (owner) => ({ context: owner, permissions, accessVersion }),
    activeScopes: async (parent) => {
      assert.deepEqual(parent, { principal, clientId: 'client', grantId: 'grant' });
      return active;
    },
  });
  const issue = (change = {}, bearer = 'valid') =>
    auth.issueToken(
      new Request(resource + '/tokens', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + bearer, 'content-type': 'application/json' },
        body: JSON.stringify({
          label: 'read only',
          scopes: ['inventory.read'],
          expiresAt: expiresAt - 1,
          ...change,
        }),
      }),
    );
  assert.equal((await issue({}, 'invalid')).status, 401);
  assert.equal((await issue({ principal: { ...principal, scopeId: 'london' } })).status, 400);
  assert.equal((await issue({ expiresAt: expiresAt + 1 })).status, 403);
  assert.equal((await issue({ scopes: ['tokens.issue'] })).status, 403);
  assert.equal((await issue({ scopes: ['inventory.write'] })).status, 403);
  permissions = ['inventory.read'];
  assert.equal((await issue()).status, 403);
  permissions = all;
  scopes = ['inventory.read'];
  assert.equal((await issue()).status, 403);
  scopes = all.slice(0, 2);
  assert.equal(rows.size, 0);
  const result = await issue();
  assert.equal(result.status, 201);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  const { secret } = await result.json();
  assert.equal((await issue({}, secret)).status, 403);
  assert.deepEqual(await auth.authenticate(request(secret)), {
    context: principal,
    permissions: ['inventory.read'],
  });
  accessVersion = '2';
  assert.equal((await issue()).status, 403);
  assert.equal((await auth.authenticate(request(secret))).status, 403);
  assert.equal((await auth.authenticate(request('valid'))).status, 403);
  accessVersion = '1';
  permissions = [];
  assert.deepEqual((await auth.authenticate(request(secret))).permissions, []);
  active = null;
  assert.equal((await auth.authenticate(request(secret))).status, 401);
  assert.equal((await issue()).status, 403);
});

test('personal tokens cannot cross membership lifetimes or omit their issuance version', async () => {
  const { storage, rows, authorize } = fixture();
  let member = await authorize(principal);
  const auth = createAuth({ resource, storage, authorize: async () => member });
  const old = await auth.tokens.issue(input);
  member = null;
  assert.equal((await auth.authenticate(request(old.secret))).status, 403);
  member = { ...(await authorize(principal)), accessVersion: '2' };
  assert.equal((await auth.authenticate(request(old.secret))).status, 403);
  member.credentialVersion = 'membership-A';
  const current = await auth.tokens.issue(input);
  member.accessVersion = '3';
  assert.deepEqual((await auth.authenticate(request(current.secret))).permissions, input.scopes);
  member.credentialVersion = 'membership-B';
  assert.equal((await auth.authenticate(request(current.secret))).status, 403);
  delete rows.get(current.id).credentialVersion;
  assert.equal((await auth.authenticate(request(current.secret))).status, 401);
});

test('catalog membership narrows live grants, OAuth scopes and personal token issuance', async () => {
  const { storage } = fixture();
  const permissions = definePermissions({ Read: 'inventory.read', Issue: 'tokens.issue', Cost: 'cost.read' });
  let live = ['inventory.read', 'unknown', 'tokens.issue'];
  const auth = createAuth({
    resource,
    permissions,
    storage,
    authorize: async () => ({ context: {}, permissions: live, accessVersion: '1' }),
    oauth: {
      issuer: 'https://issuer.example',
      verify: async () => ({
        principal,
        credentialVersion: '1',
        scopes: ['unknown', 'inventory.read', 'cost.read'],
      }),
    },
  });
  assert.deepEqual(live.filter(permissions.isPermission), ['inventory.read', 'tokens.issue']);
  assert.deepEqual((await auth.session(principal).authorize()).permissions, [
    'inventory.read',
    'tokens.issue',
  ]);
  assert.deepEqual((await auth.authenticate(request('oauth'))).permissions, ['inventory.read']);
  await assert.rejects(auth.tokens.issue({ ...input, scopes: ['unknown'] }));
  const { secret } = await auth.tokens.issue(input);
  live = ['unknown'];
  assert.deepEqual((await auth.authenticate(request(secret))).permissions, []);
  assert.deepEqual((await auth.authenticate(request('oauth'))).permissions, []);
});

test('application sessions cannot masquerade as Bearer verifiers', () => {
  const { authorize, storage } = fixture();
  const oauth = { issuer: resource, verify: async () => null };
  assert.equal('authenticate' in createAuth({ authorize }), false);
  for (const options of [
    { oauth },
    { storage },
    { resource },
    { resource, oauth, activeScopes: async () => [] },
  ])
    assert.throws(() => createAuth({ authorize, ...options }), TypeError);
});

test('invalid adapters fail at registration, unavailable adapters fail at request time', async () => {
  const { authorize, storage } = fixture();
  assert.throws(() => createAuth({}), /authorize/);
  for (const key of Object.keys(storage))
    assert.throws(
      () => createAuth({ resource, authorize, storage: { ...storage, [key]: undefined } }),
      new RegExp('storage[.]' + key),
    );
  assert.throws(() => createAuth({ resource, authorize, oauth: { issuer: resource } }), /oauth.verify/);
  const auth = createAuth({ resource, authorize, storage });
  const { secret } = await auth.tokens.issue(input);
  storage.get = async () => {
    throw Error('offline');
  };
  assert.equal((await auth.authenticate(request(secret))).status, 503);
});

test('registration fixes the permission vocabulary while grants stay live', async () => {
  let reads = 0,
    calls = 0;
  const auth = createAuth({
    get permissions() {
      return ++reads === 1 ? { isPermission: (name) => name === 'read' } : undefined;
    },
    async authorize() {
      return {
        context: {},
        accessVersion: 'v1',
        permissions: ++calls === 1 ? ['read', 'unknown'] : ['unknown'],
      };
    },
  });
  const session = auth.session(principal);
  assert.equal(auth.isPermission('unknown'), false);
  assert.deepEqual((await session.authorize()).permissions, ['read']);
  assert.deepEqual((await session.authorize()).permissions, []);
  assert.equal(reads, 1);
});

test('new personal tokens require a valid selection even under a legacy OAuth grant', async () => {
  const ids = ['A', 'B'];
  const { rows, storage } = fixture();
  const permissions = ['projects.read', 'tokens.issue'];
  const authorize = async () => ({ context: { ids }, permissions, accessVersion: '1' });
  const restrictions = {
    apply(ctx, value) {
      const subset = value.split(',');
      return subset.every((id) => ctx.ids.includes(id)) ? { ids: subset } : null;
    },
    contains: (parent, child) => child.split(',').every((id) => parent.split(',').includes(id)),
  };
  const scopes = [permissions[0]];
  const restriction = ids[0];
  const identity = {
    principal,
    clientId: 'app',
    grantId: 'grant',
    scopes: permissions,
    credentialVersion: '1',
    expiresAt: Date.now() + 600000,
    restriction,
  };
  const options = {
    resource,
    storage,
    authorize,
    activeScopes: async () => permissions,
    oauth: { issuer: 'https://id.example', verify: async () => identity },
  };
  const auth = createAuth({ ...options, restrictions });
  await assert.rejects(auth.tokens.issue({ ...input, scopes }));
  const legacy = await createAuth(options).tokens.issue({ ...input, scopes });
  assert.deepEqual((await auth.authenticate(request(legacy.secret))).context, { ids });
  const token = await auth.tokens.issue({ ...input, scopes, restriction });
  const read = async (key) => (await auth.authenticate(request(key))).context;
  assert.deepEqual(await read(token.secret), { ids: [restriction] });
  assert.deepEqual(await read('oauth'), { ids: [restriction] });
  const plain = createAuth(options);
  assert.equal((await plain.authenticate(request(token.secret))).status, 403);
  await assert.rejects(plain.tokens.issue({ ...input, scopes, restriction }));
  await assert.rejects(auth.tokens.issue({ ...input, scopes, restriction: 'unknown' }));
  const child = (value) =>
    auth.issueToken(
      new Request(resource + '/tokens', {
        method: 'POST',
        headers: { Authorization: 'Bearer oauth' },
        body: JSON.stringify({ label: 'child', expiresAt: Date.now() + 30000, scopes, restriction: value }),
      }),
    );
  assert.equal((await child(ids[1])).status, 403);
  identity.restriction = ids.join(',');
  const issued = await child(ids[1]);
  assert.equal(issued.status, 201);
  assert.deepEqual(await read((await issued.json()).secret), { ids: [ids[1]] });
  delete identity.restriction;
  assert.deepEqual(await read('oauth'), { ids });
  const before = rows.size;
  assert.equal((await child()).status, 403);
  assert.equal(rows.size, before);
  assert.equal((await child(ids[0])).status, 201);
});

test('the typed restriction contract validates stored values and rejects unproven subsets', async () => {
  const { defineRestrictions } = await import('@agent-inside/auth/client');
  const contract = defineRestrictions(
    (value) => (typeof value?.id === 'number' ? { id: value.id } : null),
    (choices) => (Array.isArray(choices) ? choices : null),
  );
  const policy = contract.policy({
    choices: (ctx) => ctx.ids,
    apply: (ctx, selection) => (ctx.ids.includes(selection.id) ? { ids: [selection.id] } : null),
  });
  assert.equal(contract.choices({}), null);
  assert.equal(contract.decode('{'), null);
  assert.throws(() => contract.encode({ id: 'bad' }));
  const selected = contract.encode({ id: 2 });
  assert.deepEqual(policy.apply({ ids: [1, 2] }, selected, []), { ids: [2] });
  assert.equal(policy.contains(selected, contract.encode({ id: 1 })), false);
});
