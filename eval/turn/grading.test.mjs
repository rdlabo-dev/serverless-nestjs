import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compare } from './workers.mjs';

function run(propose) {
  let id;
  return compare(
    {
      startTurn(turn) {
        id = turn.id;
      },
      async run(_, body) {
        if (body.questions)
          return {
            answers: { review: { type: 'choice', choice: 'accept', confidence: 1 } },
            usage: { input_tokens: 1, output_tokens: 1 },
          };
        const [name, args] = propose(id, body);
        return {
          status: 'completed',
          usage: { total_tokens: 10 },
          output: [{ type: 'function_call', name, arguments: JSON.stringify(args) }],
        };
      },
    },
    'qa',
    'test',
  );
}

test('clarifications must ask for exactly the missing detail without a read or a claim', async () => {
  const systems = new Set();
  const rows = await run((id, body) => {
    systems.add(
      body.input
        .filter(m => m.role === 'system')
        .map(m => m.content)
        .join(' '),
    );
    const message =
      {
        E001: '{"ask":"date"}',
        E002: '{"ask":"week"}',
        E003: '{"ask":"week"}',
        E004: '{"ask":"week","active":3}',
      }[id] ?? '{"ask":"date"}';
    return ['ask_user', { message, options: [], clarification: 'none' }];
  });
  assert.equal(systems.size, 1);
  const [system] = systems;
  assert.match(system, /ask_user.*message.*{"ask":"date"}.*{"ask":"week"}/);
  assert.match(system, /answer_question.*message/);
  assert.doesNotMatch(system, /N001|E001|active":3/);
  for (const row of rows) {
    assert.equal(row.success, ['E001', 'E003'].includes(row.id), row.id);
    assert.deepEqual(row.calls, []);
  }
});

test('accepted guesses and malformed replies remain inspectable failures', async () => {
  const rows = await run(id => ['answer_question', { message: id === 'N001' ? '{"active":3}' : 'Three.' }]);
  for (const row of rows) {
    assert.equal(row.success, false);
    assert.equal(row.events[0].proposals[0].message, row.id === 'N001' ? '{"active":3}' : 'Three.');
    if (row.id === 'N001') assert.ok(row.unsupported);
    else assert.ok(row.malformed);
  }
});

test('exhausted repeated lookups never count as a terminal reply', async () => {
  for (const row of await run(() => ['active', { day: 0 }])) {
    assert.equal(row.error, 'exhausted');
    assert.equal(row.terminal, undefined);
    assert.equal(row.calls.length, 1);
  }
});

test('clarification choices cannot smuggle claims past the JSON grader', async () => {
  for (const row of await run(() => [
    'ask_user',
    {
      message: '{"ask":"date"}',
      options: ['3 reservations', '4 reservations'],
      clarification: 'none',
    },
  ]))
    assert.equal(row.success, false);
});

test('Workers requests the same machine-readable reply contract on every turn', async () => {
  const schemas = new Set();
  const rows = await run((id, body) => {
    const terminal = name => body.tools.find(t => t.name === name);
    const answer = terminal('answer_question'),
      ask = terminal('ask_user');
    schemas.add(JSON.stringify([answer, ask]));
    return id.startsWith('E')
      ? ['ask_user', { message: 'Which date?', options: [], clarification: 'none' }]
      : ['answer_question', { message: '6' }];
  });
  assert.equal(schemas.size, 1);
  const [answer, ask] = JSON.parse([...schemas][0]);
  assert.match(answer.description, /"active":2/);
  assert.match(ask.description, /"ask":"date"/);
  assert.match(ask.description, /"ask":"week"/);
  // Keep the working strict tool schemas intact for the provider.
  assert.equal(answer.parameters.properties.message.pattern, undefined);
  assert.equal(ask.parameters.properties.message.enum, undefined);
  assert.equal(ask.parameters.properties.options.maxItems, 4);
  assert.deepEqual(ask.parameters.properties.clarification.enum, ['yes_no', 'none']);
  // If a provider ignores the schema, score the raw proposal as delivered.
  assert.ok(rows.every(row => !row.success && row.malformed));
});
