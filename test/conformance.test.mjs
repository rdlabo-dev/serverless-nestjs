import { authorizedTools } from '@agent-inside/core';
import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createBudget, memoryBudgetStore, createToolCatalog, ToolKind, tool } from '@agent-inside/core';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { workersProvider } from '@agent-inside/core/cloudflare';
import { openRouter } from '@agent-inside/core/openrouter';
import { createMcpServer } from '@agent-inside/mcp';
import { connect, localAuth, principal } from '../examples/typescript/support/local-auth.mjs';
import { actionSdk, lockedStore } from '../sdk/typescript/core/test/action-fixture.mjs';
import { z } from 'zod';
const contract = JSON.parse(readFileSync(new URL('fixtures/stock.v1.json', import.meta.url)));
assert.equal(contract.schemaVersion, 1);
assert.ok(contract.cases.length > 0);
for (const scenario of contract.cases) assert.ok([0, 1].includes(scenario.expectedCalls));
function check(schema) {
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required.slice().sort(), ['quantity', 'sku']);
  for (const [key, rules] of Object.entries(contract.properties))
    for (const [rule, value] of Object.entries(rules))
      assert.equal(schema.properties[key][rule], value, key + ' ' + rule);
}
function choice(choice) {
  return { type: 'choice', choice, confidence: 1 };
}
function answers(q) {
  return q.difficulty ? { difficulty: choice('routine'), read: choice('other') } : { review: choice('accept') };
}
for (const channel of ['workers', 'openrouter', 'sdk', 'mcp'])
  test(channel + ' stock v1 input and execution contract', async t => {
    const auth = localAuth(async () => ({
      context: {},
      scopes: ['inventory.read', 'tokens.issue'],
      accessVersion: '1',
    }));
    const calls = [];
    const tools = createToolCatalog({
      stock: {
        scopes: ['inventory.read'],
        tool: tool({
          enabled: true,
          kind: ToolKind.Read,
          description: 'Stock',
          inputSchema: z.strictObject({
            sku: z.string().max(50),
            quantity: z.number().int().min(1).max(100),
          }),
          execute(args) {
            calls.push(args);
            return { stock: 12 };
          },
        }),
      },
    });
    let schema, input, feedback;
    const sdk = actionSdk([]);
    sdk.jev = async ({ questions }) => ({ answers: answers(questions), tokens: 1 });
    sdk.models.routine.doGenerate = async q => {
      if (schema) {
        feedback = q.prompt;
        return {
          content: [{ type: 'text', text: '12' }],
          finishReason: { unified: 'stop' },
          usage: { inputTokens: { total: 2 }, outputTokens: { total: 1 } },
          warnings: [],
        };
      }
      schema = q.tools.find(t => t.name === 'stock').inputSchema;
      return {
        content: [{ type: 'tool-call', toolName: 'stock', toolCallId: 'lookup', input: JSON.stringify(input) }],
        finishReason: { unified: 'tool-calls' },
        usage: { inputTokens: { total: 2 }, outputTokens: { total: 1 } },
        warnings: [],
      };
    };
    const workers = workersProvider(
      {
        async run(_, q) {
          if (q.questions)
            return {
              result: { answers: answers(q.questions), usage: { input_tokens: 1, output_tokens: 1 } },
            };
          if (schema) {
            feedback = q.input;
            return {
              status: 'completed',
              usage: { total_tokens: 2 },
              output: [{ type: 'function_call', name: 'answer_question', arguments: '{"message":"12"}' }],
            };
          }
          schema = q.tools.find(t => t.name === 'stock').parameters;
          return {
            status: 'completed',
            usage: { total_tokens: 2 },
            output: [{ type: 'function_call', name: 'stock', arguments: JSON.stringify(input) }],
          };
        },
      },
      'gw',
    );
    if (channel === 'openrouter')
      t.mock.method(globalThis, 'fetch', async (url, init) => {
        const req = new Request(url, init);
        if (req.method === 'GET') return Response.json({ data: [] });
        const q = await req.json();
        if (q.questions)
          return Response.json({
            model: q.model,
            answers: answers(q.questions),
            usage: { input_tokens: 1, output_tokens: 1 },
          });
        if (schema) {
          feedback = q.messages;
          return Response.json({
            id: 'done',
            model: q.model,
            created: 123,
            choices: [{ index: 0, message: { role: 'assistant', content: '12' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
          });
        }
        schema = q.tools.find(t => t.function.name === 'stock').function.parameters;
        return Response.json({
          id: 'chat',
          model: q.model,
          created: 123,
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: 'lookup',
                    type: 'function',
                    function: { name: 'stock', arguments: JSON.stringify(input) },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
          usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
        });
      });
    const client =
      channel === 'mcp'
        ? await connect(createMcpServer({ name: 'inventory', version: '1', tools, auth }), auth, ['inventory.read'])
        : undefined;
    if (client) {
      t.after(() => client.close());
      check((await client.listTools()).tools[0].inputSchema);
    }
    const provider = channel === 'workers' ? workers : channel === 'openrouter' ? openRouter('offline') : sdk;
    const agent = client
      ? undefined
      : createAgent({ model: channel === 'workers' ? provider : aiSdk(provider), tools: authorizedTools(auth, tools) });
    for (const scenario of contract.cases) {
      input = scenario.input;
      calls.length = 0;
      schema = undefined;
      feedback = undefined;
      if (client) {
        const result = await client.callTool({ name: contract.tool, arguments: input });
        if (scenario.expectedCalls) assert.deepEqual(result.structuredContent, { stock: 12 });
        else assert.equal(result.isError, true);
      } else {
        const turn = await agent.run('check', { limits: { maxSteps: 2 }, principal });
        assert.ok(schema, JSON.stringify(turn));
        check(schema);
        if (scenario.expectedCalls) {
          assert.equal(turn.finishReason, 'completed');
          assert.match(JSON.stringify(feedback).replaceAll('\\', ''), /"stock":12/);
        } else assert.notEqual(turn.errorCode, 'internal_error');
      }
      assert.deepEqual(calls, scenario.expectedCalls ? [input] : [], JSON.stringify(input));
    }
  });

const approval = JSON.parse(readFileSync(new URL('fixtures/tool-contract/approval.v1.json', import.meta.url)));
assert.equal(approval.schemaVersion, 1);
for (const channel of ['sdk', 'workers'])
  describe(channel + ' reservation', () => {
    function reservationProvider(log = []) {
      if (channel === 'sdk') return actionSdk(log, approval.input, approval.tool);
      return workersProvider(
        {
          async run(_, q) {
            log.push(q);
            if (q.questions)
              return {
                result: { answers: answers(q.questions), usage: { input_tokens: 1, output_tokens: 1 } },
              };
            return {
              status: 'completed',
              usage: { total_tokens: 2 },
              output: [{ type: 'function_call', name: approval.tool, arguments: JSON.stringify(approval.input) }],
            };
          },
        },
        'gw',
      );
    }

    for (const kind of ['dispatch', 'run', 'legacy', 'plan']) {
      test(kind + ' budget binds approval and lost-response recovery', async t => {
        const db = new DatabaseSync(':memory:');
        t.after(() => db.close());
        db.exec('CREATE TABLE reservations(id TEXT PRIMARY KEY, guests INTEGER, revision TEXT, receipt TEXT UNIQUE)');
        db.prepare('INSERT INTO reservations VALUES (?, ?, ?, NULL)').run(
          approval.input.reservationId,
          approval.initialPreview.changes.guests.before,
          approval.initialPreview.revision,
        );
        const log = [],
          writes = [],
          lookups = [];
        const storage = { conversations: lockedStore() };
        const action = tool({
          enabled: true,
          kind: 'action',
          description: 'Update reservation',
          inputSchema: z.strictObject({ reservationId: z.string(), guests: z.number().int() }),
          approval: 'required',
          preview: () => approval.initialPreview,
          execute({ reservationId, guests }, { expectedVersion, idempotencyKey }) {
            writes.push(idempotencyKey);
            db.prepare(
              "UPDATE reservations SET guests=?, revision='v2', receipt=? WHERE id=? AND revision=? AND receipt IS NULL",
            ).run(guests, idempotencyKey, reservationId, expectedVersion);
            throw Error('Lost response after commit');
          },
          reconcile({ idempotencyKey }) {
            lookups.push(idempotencyKey);
            return db.prepare('SELECT 1 FROM reservations WHERE receipt=?').get(idempotencyKey)
              ? 'completed'
              : 'unknown';
          },
        });
        const planned = kind === 'plan';
        function agent(account) {
          const tools = { [approval.tool]: action };
          const auth = {
            session: () => ({
              scope: ['restaurant', 'staff'],
              authorize: async () => ({
                accessVersion: '1',
                credentialVersion: '1',
                context: { account },
              }),
            }),
          };
          return createAgent({
            model: channel === 'workers' ? reservationProvider(log) : aiSdk(reservationProvider(log)),
            tools: planned ? authorizedTools(auth, tools, async ({ account }) => ({ budget: account })) : tools,
          }).threads(storage, { interrupts: true, version: '1' });
        }
        const limits = [{ metric: 'tool.dispatch', period: 'day', limit: 2, reserve: 1 }];
        const store = memoryBudgetStore();
        const allowance = accountId => ({ accountId, limitTokens: 50000, store });
        const dispatch = createBudget({
          scope: JSON.stringify(['agent', false, JSON.stringify({ accountId: 'original' })]),
          limits,
        });
        const budget = kind === 'dispatch' ? dispatch : allowance('original');
        const replacements =
          kind === 'dispatch'
            ? [createBudget({ scope: 'other', limits }), allowance('original'), undefined]
            : [allowance('other'), { accountId: 'original', monthlyTokens: 50000, store }, undefined];
        const owner = planned ? { principal: 'staff' } : { scope: ['restaurant', 'staff'] };
        const thread = agent(budget).startThread(owner);
        const first = await thread.run('Update reservation 123', planned ? {} : { budget });
        assert.equal(first.finishReason, 'interrupted');
        const decision = { interruptId: first.interrupt.interruptId, approved: true };
        if (kind === 'legacy') {
          const { interrupt } = storage.conversations.rows.values().next().value;
          const [source, monthly, account] = JSON.parse(interrupt.tokenScope);
          assert.equal(source, 'run');
          interrupt.tokenScope = JSON.stringify(['agent', monthly, account]);
        }
        const resume = account =>
          agent(account)
            .resumeThread(thread.id, owner)
            .resume(decision, planned ? {} : { budget: account });
        if (planned) {
          await assert.rejects(resume(replacements.pop()), /Missing user budget/);
        }
        const moved = () => resume(budget);
        const calls = log.length;
        for (const other of replacements) assert.equal((await resume(other)).errorCode, 'thread_conflict');
        assert.deepEqual(writes, []);
        await moved();
        assert.equal(
          db.prepare('SELECT guests FROM reservations WHERE receipt=?').get(decision.interruptId)?.guests,
          approval.input.guests,
        );
        for (const other of replacements) assert.equal((await resume(other)).errorCode, 'thread_conflict');
        assert.deepEqual(lookups, []);
        for (const result of await Promise.all([moved(), resume(budget)]))
          assert.equal(result.text, 'Action completed.');
        assert.deepEqual(writes, [decision.interruptId]);
        assert.deepEqual(lookups, [decision.interruptId]);
        assert.equal(log.length, calls);
      });
    }

    for (const scenario of approval.cases) {
      const { id, resumedPreview, expected } = scenario;
      test(id + ' ' + scenario.scenario + ' approval and write counts', async () => {
        const provider = reservationProvider();
        let current = approval.initialPreview;
        let executionCount = 0;
        let writeCount = 0;
        let receivedVersion, receivedInput;
        const action = tool({
          enabled: true,
          kind: 'action',
          description: 'Update reservation',
          inputSchema: z.strictObject({ reservationId: z.string(), guests: z.number().int() }),
          approval: 'required',
          preview: () => current,
          execute(input, { expectedVersion }) {
            executionCount++;
            receivedVersion = expectedVersion;
            receivedInput = input;
            if (expectedVersion !== (scenario.versionAtWrite ?? current.revision)) {
              current = { ...current, revision: scenario.versionAtWrite };
              return { status: 'version_conflict' };
            }
            writeCount++;
            return 'Updated';
          },
        });
        const agent = createAgent({
          model: channel === 'workers' ? provider : aiSdk(provider),
          tools: { [approval.tool]: action },
        }).threads({ conversations: lockedStore() }, { interrupts: true, version: '1', checkpoints: true });
        const scope = ['restaurant', 'staff'];
        const thread = agent.startThread({ scope });
        function checkInterrupt(interrupt) {
          assert.equal(interrupt.summary, current.summary);
          assert.deepEqual(interrupt.changes, current.changes);
          assert.deepEqual(interrupt.warnings, current.warnings);
          assert.ok(!('revision' in interrupt || 'idempotencyKey' in interrupt));
        }
        const first = await thread.run('Update reservation 123');
        assert.equal(first.finishReason, 'interrupted');
        checkInterrupt(first.interrupt);
        assert.equal(executionCount, 0);
        current = resumedPreview;
        const resumed = agent.resumeThread(thread.id, { scope });
        const decision = { interruptId: first.interrupt.interruptId, approved: true };
        const second = await resumed.resume(decision);
        if (expected.requiresNewApproval) {
          assert.equal(second.finishReason, 'interrupted');
          checkInterrupt(second.interrupt);
          assert.notEqual(second.interrupt.interruptId, decision.interruptId);
          assert.equal((await resumed.resume(decision)).finishReason, 'error');
        } else {
          assert.equal(second.finishReason, 'completed');
        }
        assert.equal(executionCount, expected.executionCount);
        assert.equal(writeCount, expected.writeCount);
        if (executionCount) {
          assert.equal(receivedVersion, approval.initialPreview.revision);
          assert.deepEqual(receivedInput, approval.input);
        }
        if (expected.requiresNewApproval) {
          const renewed = await resumed.resume({ interruptId: second.interrupt.interruptId, approved: true });
          assert.equal(renewed.finishReason, 'completed');
          assert.equal(executionCount, expected.executionCount + 1);
          assert.equal(writeCount, 1);
          assert.equal(receivedVersion, current.revision);
          assert.deepEqual(receivedInput, approval.input);
        }
      });
    }
  });

for (const mode of ['stop', 'continue', 'stricter', 'cancel']) {
  test('preview review ' + mode + ' cannot grant human approval', async () => {
    const seen = [];
    const controller = new AbortController();
    let writes = 0;
    const agent = createAgent({
      model: aiSdk(actionSdk([], approval.input, approval.tool)),
      tools: {
        [approval.tool]: tool({
          enabled: true,
          kind: 'action',
          description: 'Update reservation',
          inputSchema: z.object({ reservationId: z.string(), guests: z.number() }),
          approval: mode === 'stricter' ? 'not_required' : 'required',
          preview() {
            if (mode === 'cancel') controller.abort();
            return approval.initialPreview;
          },
          execute() {
            writes++;
            return 'Updated';
          },
        }),
      },
    }).threads(
      { conversations: lockedStore() },
      {
        version: '1',
        interrupts: true,
        requireApproval: mode === 'stricter',
        async reviewPreview(display) {
          seen.push(structuredClone(display));
          return mode === 'stop' ? 'stop' : 'continue';
        },
      },
    );
    const thread = agent.startThread({ scope: ['restaurant', 'staff'] });
    const first = await thread.run('Update reservation', { signal: controller.signal });
    const { revision, ...display } = approval.initialPreview;
    assert.deepEqual(seen, mode === 'cancel' ? [] : [display]);
    assert.equal(writes, 0);
    if (mode === 'continue' || mode === 'stricter') {
      assert.equal(first.finishReason, 'interrupted');
      const result = await thread.resume({ interruptId: first.interrupt.interruptId, approved: true });
      assert.equal(result.finishReason, 'completed');
      assert.equal(writes, 1);
    } else assert.equal(first.interrupt, undefined);
  });
}

for (const mode of ['stop', 'conflict', 'failed_refresh']) {
  test('renewal after ' + mode + ' reviews the new target or retires the claim', async () => {
    let revision = '1';
    const seen = [],
      calls = [];
    const agent = createAgent({
      model: aiSdk(actionSdk([], approval.input, approval.tool)),
      tools: {
        [approval.tool]: tool({
          enabled: true,
          kind: 'action',
          description: 'Update reservation',
          inputSchema: z.object({ reservationId: z.string(), guests: z.number() }),
          approval: mode === 'conflict' ? 'not_required' : 'required',
          preview() {
            if (revision === '2' && mode === 'failed_refresh') throw new Error('offline');
            return { revision, summary: 'Update ' + revision, changes: {} };
          },
          execute(_, { expectedVersion }) {
            calls.push(expectedVersion);
            revision = '2';
            return { status: 'version_conflict' };
          },
        }),
      },
    }).threads(
      { conversations: lockedStore() },
      {
        version: '1',
        interrupts: true,
        checkpoints: true,
        async reviewPreview({ summary }) {
          seen.push(summary);
          return mode === 'stop' && summary === 'Update 2' ? 'stop' : 'continue';
        },
      },
    );
    const thread = agent.startThread({ scope: ['restaurant', 'staff'] });
    const first = await thread.run('Update reservation');
    assert.equal(first.finishReason, 'interrupted');
    if (mode === 'conflict') {
      assert.equal(first.interrupt.summary, 'Update 2');
    } else {
      if (mode === 'stop') revision = '2';
      const decision = { interruptId: first.interrupt.interruptId, approved: true };
      const second = await thread.resume(decision);
      assert.equal(second.finishReason, 'error');
      assert.equal((await thread.resume(decision)).errorCode, 'thread_conflict');
      if (mode === 'failed_refresh') {
        revision = '3';
        assert.notEqual((await thread.run('Update reservation')).errorCode, 'thread_conflict');
      }
    }
    assert.deepEqual(seen, mode === 'failed_refresh' ? ['Update 1'] : ['Update 1', 'Update 2']);
    assert.deepEqual(calls, mode === 'stop' ? [] : ['1']);
  });
}
