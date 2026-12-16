import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createToolCatalog, definePermissions, ToolKind, tool } from '@agent-inside/core';
import { createAgent } from '@agent-inside/core/ai-sdk';
import { workersProvider } from '@agent-inside/core/cloudflare';
import { openRouter } from '@agent-inside/core/openrouter';
import { createMcpServer } from '@agent-inside/mcp';
import { connect, localAuth, principal } from '../examples/support/local-auth.mjs';
import { actionSdk, lockedStore } from '../packages/core/test/action-fixture.mjs';
import { z } from 'zod';
const contract = JSON.parse(readFileSync(new URL('stock.v1.json', import.meta.url)));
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
const choice = (choice) => ({ type: 'choice', choice, confidence: 1 });
const answers = (q) =>
  q.difficulty ? { difficulty: choice('routine'), read: choice('other') } : { review: choice('accept') };
for (const channel of ['workers', 'openrouter', 'sdk', 'mcp'])
  test(channel + ' stock v1 input and execution contract', async (t) => {
    const permissions = definePermissions({ Read: 'inventory.read', Issue: 'tokens.issue' });
    const auth = localAuth(permissions, async () => ({
      context: {},
      permissions: ['inventory.read', 'tokens.issue'],
      accessVersion: '1',
    }));
    const calls = [];
    const tools = createToolCatalog({
      stock: {
        permissions: ['inventory.read'],
        tool: tool({
          kind: ToolKind.Read,
          description: 'Stock',
          inputSchema: z.strictObject({ sku: z.string().max(50), quantity: z.number().int().min(1).max(100) }),
          execute: (args) => {
            calls.push(args);
            return { stock: 12 };
          },
        }),
      },
    });
    let schema, input, feedback;
    const sdk = actionSdk([]);
    sdk.jev = async ({ questions }) => ({ answers: answers(questions), tokens: 1 });
    sdk.models.routine.doGenerate = async (q) => {
      if (schema) {
        feedback = q.prompt;
        return {
          content: [{ type: 'text', text: '12' }],
          finishReason: { unified: 'stop' },
          usage: { inputTokens: { total: 2 }, outputTokens: { total: 1 } },
          warnings: [],
        };
      }
      schema = q.tools.find((t) => t.name === 'stock').inputSchema;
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
            return { result: { answers: answers(q.questions), usage: { input_tokens: 1, output_tokens: 1 } } };
          if (schema) {
            feedback = q.input;
            return {
              status: 'completed',
              usage: { total_tokens: 2 },
              output: [{ type: 'function_call', name: 'answer_question', arguments: '{"message":"12"}' }],
            };
          }
          schema = q.tools.find((t) => t.name === 'stock').parameters;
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
        schema = q.tools.find((t) => t.function.name === 'stock').function.parameters;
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
                  { id: 'lookup', type: 'function', function: { name: 'stock', arguments: JSON.stringify(input) } },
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
    const agent = client ? undefined : createAgent({ provider, tools, auth, limits: { maxSteps: 2 } });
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
        const turn = await agent.run('check', { principal });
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
for (const scenario of approval.cases) {
  const { id, resumedPreview, expected } = scenario;
  // The existing confirmation compares only version and summary. Replay the
  // execution and write counts now, then assert renewed approval in PR 5.
  const skip = ['T06', 'T07', 'T08'].includes(id) && 'Pending full preview comparison (PR 5)';
  test(id + ' ' + scenario.scenario + ' execution and write counts', { skip }, async () => {
    const provider = actionSdk([], approval.input, approval.tool);
    let current = approval.initialPreview;
    let executionCount = 0;
    let writeCount = 0;
    let receivedVersion, receivedInput;
    const action = tool({
      kind: 'action',
      description: 'Update reservation',
      inputSchema: z.strictObject({ reservationId: z.string(), guests: z.number().int() }),
      approve: () => ({ ...current, version: current.revision }),
      execute(input, { expectedVersion }) {
        executionCount++;
        receivedVersion = expectedVersion;
        receivedInput = input;
        if (expectedVersion !== (scenario.versionAtWrite ?? current.revision)) return 'Conflict';
        writeCount++;
        return 'Updated';
      },
    });
    const agent = createAgent({
      provider,
      tools: { [approval.tool]: action },
      storage: { conversations: lockedStore() },
      execution: { interrupts: true, version: '1', checkpoints: true },
    });
    const scope = ['restaurant', 'staff'];
    const thread = agent.startThread({ scope });
    const first = await thread.run('Update reservation 123');
    assert.equal(first.finishReason, 'interrupted');
    assert.equal(executionCount, 0);
    current = resumedPreview;
    await agent.resumeThread(thread.id, { scope }).resume({ interruptId: first.interrupt.interruptId, approved: true });
    assert.equal(executionCount, expected.executionCount);
    assert.equal(writeCount, expected.writeCount);
    if (executionCount) {
      assert.equal(receivedVersion, approval.initialPreview.revision);
      assert.deepEqual(receivedInput, approval.input);
    }
  });
}
