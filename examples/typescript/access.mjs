import assert from 'node:assert/strict';
import { ToolKind, createToolCatalog, tool } from '@agent-inside/core';
import { bindTools } from '@agent-inside/core/tools';
import { z } from 'zod';

// A personal session already has its own data. No selection or delegation.
const notes = tool({
  enabled: ctx => ctx.signedIn,
  kind: ToolKind.Read,
  description: 'List my notes',
  inputSchema: z.strictObject({}),
  outputSchema: z.array(z.string()),
  async execute(_, { context }) {
    return context.notes;
  },
});
const personal = createToolCatalog(
  { notes: { tool: notes } },
  {
    async authorize(_, input, session) {
      if (!session.signedIn) throw new Error('Sign in');
    },
  },
);
console.log(await personal.read(notes, {}, { signedIn: true, notes: ['Remember the demo'] }));

// This app can share projects. The host provides current membership and scopes.
const expense = tool({
  enabled: ctx => ctx.canSubmit,
  kind: ToolKind.Action,
  approval: 'not_required',
  description: 'Submit an expense for approval',
  inputSchema: z.strictObject({ project: z.string(), amount: z.int().positive() }),
  preview({ project, amount }) {
    return { revision: '1', summary: project, changes: { submitted: { after: amount } } };
  },
  async execute(input, { context, idempotencyKey }) {
    context.expenses.set(idempotencyKey, input);
  },
});
const member = { scopes: ['projects.read'] };
const team = createToolCatalog(
  {
    projects: {
      ...member,
      tool: tool({
        enabled: ctx => ctx.isMember,
        kind: ToolKind.Read,
        description: 'List shared projects',
        inputSchema: z.strictObject({}),
        outputSchema: z.array(z.string()),
        async execute(_, { context }) {
          return context.projects;
        },
      }),
    },
    submit: {
      preview: { ...member, enabled: ctx => ctx.isMember },

      scopes: ['projects.read', 'expenses.submit'],
      tool: expense,
    },
  },
  {
    grantedScopes: session => session.grants,

    async authorize(rule, input, session) {
      if (rule.name !== 'projects' && (!session.projects.includes(input.project) || input.amount > session.limit))
        throw new Error('Expense outside policy');
    },
  },
);
const session = {
  projects: ['design'],
  isMember: true,
  canSubmit: true,
  grants: ['projects.read'],
  limit: 50,
  expenses: new Map(),
};
const input = { project: 'design', amount: 35 };
assert.deepEqual(
  team
    .inspect(session, false)
    .filter(row => row.allowed)
    .map(row => row.rule.name),
  ['projects', 'preview_submit'],
);
const [forecast, submit] = bindTools(team.tools).filter(tool => tool.name !== 'projects');
const viewer = team.access(session);
assert.equal((await forecast.execute(input, viewer)).changes.submitted.after, 35);
await assert.rejects(forecast.execute({ ...input, project: 'private' }, viewer), /outside policy/);
session.grants.pop();
await assert.rejects(forecast.execute(input, viewer), /disabled/);
session.grants.push('projects.read');
function decision() {
  return team.inspect(session, true).find(entry => entry.rule.name === 'submit');
}
assert.deepEqual(decision().missingScopes, ['expenses.submit']);
console.log('Missing scopes', decision().missingScopes);

// Simulate a new grant and a limit change during an approval round trip.
session.grants.push('expenses.submit');
const access = team.access(session, async () => {
  session.limit = 20;
  return 'demo-receipt';
});
assert.deepEqual(
  team
    .inspect(session, true)
    .filter(row => row.allowed)
    .map(row => row.rule.name),
  ['projects', 'preview_submit', 'submit'],
);
await assert.rejects(submit.execute(input, access), /outside policy/);
assert.equal(session.expenses.size, 0);
console.log('Limit changed before dispatch. No expense submitted.');
