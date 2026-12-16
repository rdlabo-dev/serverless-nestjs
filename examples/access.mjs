import assert from 'node:assert/strict';
import { bindTools, createToolCatalog } from '@agent-inside/core/tools';
import { z } from 'zod';

// A personal session already has its own data. No selection or delegation.
const notes = {
  name: 'notes', kind: 'read', permission: 'read', description: 'List my notes',
  inputSchema: z.strictObject({}),
  async execute(_, session) { return session.notes; },
};
const personal = createToolCatalog({
  register: [add => add(notes)],
  visible: (_, session) => session.signedIn,
  async authorize(_, input, session) {
    if (!session.signedIn) throw new Error('Sign in');
  },
});
console.log(await personal.read(notes, {}, { signedIn: true, notes: ['Remember the demo'] }));

// This app can share projects. The host provides current membership and scopes.
const team = createToolCatalog({
  grantedScopes: session => session.grants,
  visible: (rule, session) => session.permissions.includes(rule.permission),
  async authorize(rule, input, session) {
    if (rule.kind === 'action' &&
        (!session.projects.includes(input.project) || input.amount > session.limit))
      throw new Error('Expense outside policy');
  },
  register: [add => {
    add({
      name: 'projects', kind: 'read', permission: 'member', scopes: ['projects.read'],
      description: 'List shared projects', inputSchema: z.strictObject({}),
      async execute(_, session) { return session.projects; },
    });
    add({
      name: 'submit', kind: 'action', permission: 'submit', scopes: ['projects.read', 'expenses.submit'],
      description: 'Submit an expense for approval',
      inputSchema: z.strictObject({ project: z.string(), amount: z.int().positive() }),
      async execute(input, session, key) { session.expenses.set(key, input); },
    });
  }],
});
const session = {
  projects: ['design'], permissions: ['member', 'submit'], grants: ['projects.read'],
  limit: 50, expenses: new Map(),
};
const submit = bindTools(team.tools).find(tool => tool.name === 'submit');
const decision = () => team.inspect(session, true).find(entry => entry.rule.name === 'submit');
assert.deepEqual(decision().missingScopes, ['expenses.submit']);
console.log('Missing scopes', decision().missingScopes);

// Simulate a new grant and a limit change during an approval round trip.
session.grants.push('expenses.submit');
const access = team.access(session, async () => {
  session.limit = 20;
  return 'demo-receipt';
});
assert.deepEqual(access.allowedTools, ['projects', 'submit']);
await assert.rejects(submit.execute({ project: 'design', amount: 35 }, access), /outside policy/);
assert.equal(session.expenses.size, 0);
console.log('Limit changed before dispatch. No expense submitted.');
