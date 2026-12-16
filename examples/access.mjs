import assert from 'node:assert/strict';
import { bindTools, createToolCatalog, previewOf, tool } from '@agent-inside/core/tools';
import { z } from 'zod';

// A personal session already has its own data. No selection or delegation.
const notes = tool({
  kind: 'read', description: 'List my notes', inputSchema: z.strictObject({}),
  async execute(_, { context }) { return context.notes; },
});
const personal = createToolCatalog({ notes: { tool: notes, permissions: ['read'] } }, {
  visible: (_, session) => session.signedIn,
  async authorize(_, input, session) {
    if (!session.signedIn) throw new Error('Sign in');
  },
});
console.log(await personal.read(notes, {}, { signedIn: true, notes: ['Remember the demo'] }));

// This app can share projects. The host provides current membership and scopes.
const expense = tool({
  kind: 'action', approval: 'not_required', description: 'Submit an expense for approval',
  inputSchema: z.strictObject({ project: z.string(), amount: z.int().positive() }),
  preview({ project, amount }) {
    return { revision: '1', summary: project, changes: { submitted: { after: amount } } };
  },
  async execute(input, { context, idempotencyKey }) { context.expenses.set(idempotencyKey, input); },
});
const quote = previewOf(expense);
const member = { permissions: ['member'], scopes: ['projects.read'] };
const team = createToolCatalog({
  projects: { ...member, tool: tool({
    kind: 'read', description: 'List shared projects', inputSchema: z.strictObject({}),
    async execute(_, { context }) { return context.projects; },
  }) },
  quote: { ...member, tool: quote },
  submit: { permissions: ['submit'], scopes: ['projects.read', 'expenses.submit'], tool: expense },
}, {
  grantedScopes: session => session.grants,
  visible: (rule, session) => rule.permissions.every(key => session.permissions.includes(key)),
  async authorize(rule, input, session) {
    if (rule.name !== 'projects' &&
        (!session.projects.includes(input.project) || input.amount > session.limit))
      throw new Error('Expense outside policy');
  },
});
const session = {
  projects: ['design'], permissions: ['member', 'submit'], grants: ['projects.read'],
  limit: 50, expenses: new Map(),
};
const input = { project: 'design', amount: 35 };
assert.deepEqual(team.access(session).allowedTools, ['projects', 'quote']);
assert.equal((await team.read(quote, input, session)).changes.submitted.after, 35);
await assert.rejects(team.read(quote, { ...input, project: 'private' }, session), /outside policy/);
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
assert.deepEqual(access.allowedTools, ['projects', 'quote', 'submit']);
await assert.rejects(submit.execute(input, access), /outside policy/);
assert.equal(session.expenses.size, 0);
console.log('Limit changed before dispatch. No expense submitted.');
