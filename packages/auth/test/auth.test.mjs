import assert from 'node:assert/strict';
import test from 'node:test';
import { createAuth } from '@agent-inside/auth';

const principal = { userId: 'alice', tenantId: 'shop', venueId: 'paris' };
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
const request = (secret, url = resource) => new Request(url, { headers: { Authorization: 'Bearer ' + secret } });
const input = { principal, scopes: ['inventory.read'], label: 'desk', expiresAt: Date.now() + 60000 };

test('personal tokens bind the owner, resource, expiration and original grants', async () => {
  const { auth, storage, rows, authorize } = fixture();
  const { secret, id } = await auth.tokens.issue(input);
  assert.equal(JSON.stringify([...rows.values()]).includes(secret), false);
  assert.equal((await auth.tokens.list({ ...principal, venueId: 'london' })).length, 0);
  assert.equal((await auth.tokens.list(principal))[0].id, id);
  await auth.tokens.revoke({ ...principal, venueId: 'london' }, id);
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

test('OAuth discovery and verifier delegation fail closed on unknown or revoked subjects', async () => {
  const issuer = 'https://issuer.example';
  const auth = createAuth({
    resource,
    oauth: {
      issuer,
      async verify(token, audience) {
        assert.equal(audience, resource);
        if (token === 'error') throw Error('private');
        return token === 'ai_pat_opaque' ? { principal, scopes: ['inventory.read'] } : null;
      },
    },
    authorize: async () => null,
  });
  assert.deepEqual(await auth.metadata().json(), {
    resource,
    authorization_servers: [issuer],
    bearer_methods_supported: ['header'],
  });
  const response = await auth.authenticate(request('unknown'));
  assert.equal(response.status, 401);
  assert.equal(
    response.headers.get('www-authenticate'),
    'Bearer resource_metadata="https://example.com/.well-known/oauth-protected-resource/mcp"',
  );
  assert.equal((await auth.authenticate(request('ai_pat_opaque'))).status, 403);
  assert.equal((await auth.authenticate(request('error'))).status, 503);
});

test('delegation requires live consent and current access, and cannot escape the parent grant', async () => {
  const { storage, rows } = fixture();
  const all = ['tokens.issue', 'inventory.read', 'inventory.write'];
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
        bearer === 'valid' ? { principal, expiresAt, clientId: 'client', grantId: 'grant', scopes } : null,
    },
    authorize: async (owner) => ({ context: owner, permissions, accessVersion: '1' }),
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
        body: JSON.stringify({ label: 'read only', scopes: ['inventory.read'], expiresAt: expiresAt - 1, ...change }),
      }),
    );
  assert.equal((await issue({}, 'invalid')).status, 401);
  assert.equal((await issue({ principal: { ...principal, venueId: 'london' } })).status, 400);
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
  assert.deepEqual(await auth.authenticate(request(secret)), { context: principal, permissions: ['inventory.read'] });
  permissions = [];
  assert.deepEqual((await auth.authenticate(request(secret))).permissions, []);
  active = null;
  assert.equal((await auth.authenticate(request(secret))).status, 401);
  assert.equal((await issue()).status, 403);
});
