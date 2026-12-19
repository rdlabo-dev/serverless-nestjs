import { loadPyodide } from 'pyodide';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pythonRuntime, localPythonSession } from './python-node.js';
import { inspect, inspectDefinitions } from './src/trace.ts';
import { demoSession, demos } from './demos.js';
import { infer } from './python-model.js';

const py = await loadPyodide();
const create = await pythonRuntime(py);

test('Python previews use the Rust public projection without exposing a revision', async () => {
  const result = await py.runPythonAsync(`
from agent_inside import Agent, ToolKind, tool
from agent_inside._turn import Turn

def quote(guests: int):
    return dict(revision="private", summary="Change seats", changes={"guests": {"after": guests}})

@tool(kind=ToolKind.ACTION, preview=quote, preview_enabled=True)
def change(guests: int, *, expected_version):
    raise AssertionError("A quote cannot write")

agent = Agent(None, tools=[change], contract_version="1")
json.dumps(await agent._operations.read("quote", {"guests": 3}, None))
`);
  assert.deepEqual(JSON.parse(result), { summary: 'Change seats', changes: { guests: { after: 3 } } });
  await assert.rejects(py.runPythonAsync(`Turn.public_preview("{}")`), /invalid preview/);
});

test('Python can resume a paginated read through the browser Wasm bridge', async () => {
  const restored = await py.runPythonAsync(`
from agent_inside import Agent, ToolKind, tool

@tool(kind=ToolKind.READ, paginate=True)
def inventory() -> str:
    return "🍷" * 3000

agent = Agent(None, tools=[inventory])
first = await agent._operations.read("inventory", {}, None)
last = await agent._operations.read("inventory", {"cursor": first["nextCursor"]}, None)
json.loads(first["text"] + last["text"])
`);
  assert.equal(restored, '🍷'.repeat(3000));
});

test('Python MCP preview includes the page envelope and hides disabled reads', async () => {
  const definitions = JSON.parse(
    await py.runPythonAsync(`
import types, sys
from agent_inside import Agent, ToolKind, tool

@tool(kind=ToolKind.READ, paginate=True)
def report() -> str:
    return "report"

@tool(kind=ToolKind.READ, enabled=False)
def private() -> str:
    return "private"

sys.modules["paged"] = types.SimpleNamespace(tools=[report, private])
session = Session("paged")
session.thread = Agent(session, tools=[report, private]).start_thread()
await session.definitions()
`),
  );
  assert.deepEqual(
    definitions.map(tool => tool.name),
    ['report'],
  );
  assert.deepEqual(definitions[0].outputSchema.anyOf[1].required, ['text', 'nextCursor', 'restarted']);
});

test('Python SDK runs the displayed reads, typed outputs and reviews in WASM', async () => {
  for (const [id, question, result] of [
    ['restaurant', '4 guests', ['7 pm', '8 pm']],
    ['inventory', 'Red', { count: 12 }],
    ['inventory', 'Blue', { count: 8 }],
    ['shared', 'Shortage blue', { sku: 'blue', missing: 12 }],
    ['shared', 'missing', { sku: 'missing', count: 0 }],
  ]) {
    const { source } = demos[id];
    const call = demos[id].parse(question);
    const session = create(source);
    try {
      const trace = JSON.parse(await session.ask(question, JSON.stringify(call)));
      assert.deepEqual(trace.result, result);
      assert.equal(trace.finishReason, 'completed');
      assert.deepEqual(trace.args, call.args);
      assert.equal(trace.reviews.length, 2);
      assert.ok(inspect(trace, 'Reviewer').rows[0][1].includes(call.name));
      assert.ok(trace.events.some(e => e.type === 'tool.completed'));
      if (source === 'tables')
        assert.ok(
          inspectDefinitions(JSON.parse(await session.definitions())).tools.some(tool => tool.output === 'string[]'),
        );
    } finally {
      session.destroy();
    }
  }
});

test('Python walkthrough keeps history, rejects blue and stops before writing or spending', async () => {
  const session = create('walkthrough');
  const { ask } = demoSession(demos.walkthrough, null, async (question, call) =>
    JSON.parse(await session.ask(question, JSON.stringify(call))),
  );
  try {
    assert.equal(await ask('Use six'), null);
    const first = await ask('Check red');
    assert.deepEqual(
      first.reviews.map(r => r.decision),
      ['arguments', 'accept', 'accept'],
    );
    assert.equal(first.events.filter(e => e.type === 'tool.completed').length, 1);
    assert.equal(first.usage.total_tokens, 24);
    assert.equal(first.events.at(-1).totalTokens, 24);
    assert.ok(first.events.at(-1).durationMs >= 0);
    const fresh = create('walkthrough');
    try {
      const followUp = { ...demos.walkthrough.parse('Use six'), stockAnswer: first.answer };
      await assert.rejects(fresh.ask('Use six', JSON.stringify(followUp)), /Missing history/);
    } finally {
      fresh.destroy();
    }
    assert.match((await ask('Use six')).answer, /Six bottles/);
    assert.match((await ask('Cases')).answer, /Two cases/);
    const preview = await ask('Preview');
    assert.match(preview.answer, /11 bottles/);
    assert.equal('revision' in preview.result, false);
    assert.doesNotMatch(await session.definitions(), /preview_reserve/);
    const reserve = await ask('Reserve');
    assert.equal(reserve.finishReason, 'confirmation_required');
    assert.deepEqual(reserve.result, preview.result);
    assert.match(reserve.answer, /from 12 to 11 bottles.*Reserve one red bottle\?.*No action taken/);
    assert.ok(!reserve.events.some(e => e.type === 'tool.completed'));
    const empty = await ask('Budget');
    assert.equal(empty.finishReason, 'budget_exceeded');
    assert.equal(empty.usage.total_tokens, 0);
  } finally {
    session.destroy();
  }
});

test('Python live bridge uses SDK-selected tools, evidence and review criteria', async () => {
  let calls = 0,
    reviews = 0;
  const provider = {
    models: { routine: 'fixture' },
    model: () => ({
      provider: 'fixture',
      specificationVersion: 'v3',
      modelId: 'fixture',
      supportedUrls: {},
      async doGenerate({ tools, prompt }) {
        calls++;
        assert.equal(tools[0].name, 'stock');
        const done = calls === 2;
        if (done) assert.match(JSON.stringify(prompt), /count.*12/);
        return {
          content: [
            done
              ? { type: 'text', text: 'Twelve.' }
              : { type: 'tool-call', toolCallId: '1', toolName: 'stock', input: '{"sku":"red"}' },
          ],
          finishReason: { unified: done ? 'stop' : 'tool-calls' },
          warnings: [],
          usage: { inputTokens: { total: 5 }, outputTokens: { total: 2 } },
        };
      },
    }),
    async jev({ questions }) {
      reviews++;
      assert.ok(questions.review.criteria.accept);
      return { answers: { review: { type: 'choice', choice: 'accept' } }, tokens: 1 };
    },
  };
  const session = await localPythonSession('inventory', provider);
  try {
    assert.equal(calls, 0);
    const result = await session.ask('在庫を調べてください');
    assert.equal(result.answer, 'Twelve.');
    assert.equal(calls, 2);
    assert.equal(reviews, 2);
    assert.equal(result.usage.total_tokens, 16);
  } finally {
    session.close();
  }
  await assert.rejects(
    infer({ jev: async () => undefined }, JSON.stringify({ rubric: { criteria: {} } })),
    /Review unavailable/,
  );
});
