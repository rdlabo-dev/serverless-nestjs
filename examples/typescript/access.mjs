import assert from 'node:assert/strict';
import { ToolKind, tool } from '@agent-inside/core';
import { bindTools, previewOf } from '@agent-inside/core/tools';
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
const [personal] = bindTools({ notes });
console.log(await personal.execute({}, { context: { signedIn: true, notes: ['Remember the demo'] } }));

// This app can share projects. The host provides current membership and target access.
const expense = tool({
  enabled: ctx => ctx.canSubmit,
  kind: ToolKind.Action,
  approval: 'required',
  description: 'Submit an expense for approval',
  inputSchema: z.strictObject({ project: z.string(), amount: z.int().positive() }),
  preview({ project, amount }, { context }) {
    if (!context.projects.includes(project) || amount > context.limit) throw new Error('Expense outside policy');
    return { revision: '1', summary: project, changes: { submitted: { after: amount } } };
  },
  async execute(input, { context, idempotencyKey }) {
    context.expenses.set(idempotencyKey, input);
  },
});
const [forecast, submit] = bindTools({ quote: previewOf(expense, ctx => ctx.isMember), submit: expense });
const session = {
  projects: ['design'],
  isMember: true,
  canSubmit: false,
  limit: 50,
  expenses: new Map(),
};
const input = { project: 'design', amount: 35 };
const viewer = { context: session };
assert.equal((await forecast.execute(input, viewer)).changes.submitted.after, 35);
await assert.rejects(forecast.execute({ ...input, project: 'private' }, viewer), /outside policy/);
assert.equal(submit.enabled(session), false);
session.isMember = false;
await assert.rejects(forecast.execute(input, viewer), /disabled/);
session.isMember = session.canSubmit = true;
const access = {
  context: session,
  async consumeApproval() {
    session.limit = 20;
    return 'demo-receipt';
  },
};
await assert.rejects(submit.execute(input, access), /outside policy/);
assert.equal(session.expenses.size, 0);
console.log('Limit changed before dispatch. No expense submitted.');
