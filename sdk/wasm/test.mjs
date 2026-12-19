import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const root = pathToFileURL(process.argv[2] + '/');
const { Agent, Turn, initialize } = await import(new URL('agent.mjs', root));
await initialize(await readFile(new URL('turn_probe_bg.wasm', root)));

if (process.argv[3] === '--replay') {
  let stdin = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) stdin += chunk;
  const [catalog, ...lines] = stdin.trimEnd().split('\n');
  const turn = Turn.open(Number(process.argv[4]), catalog);
  try {
    for (const line of lines) console.log(turn.step(line));
  } finally {
    turn.close();
  }
} else {
  const turn = Turn.open(1, '[]');
  assert.ok(JSON.parse(turn.step('{"value":null}')).generate);
  turn.close();
  turn.close();
  assert.throws(() => turn.step('{}'));
  assert.throws(() => Turn.open(-1, '[]'));

  let quantity = 12;
  let allowed = true;
  let calls = 0;
  const parameters = {
    type: 'object',
    properties: { sku: { type: 'string' } },
    required: ['sku'],
    additionalProperties: false,
  };
  const tools = {
    stock: {
      parameters,
      execute({ sku }) {
        assert.equal(sku, 'red');
        calls++;
        return quantity;
      },
    },
  };
  const model = ({ review, evidence }) => {
    if (review) return 'accept';
    return evidence.length
      ? { text: String(evidence[0].result) }
      : { calls: [{ name: 'stock', args: { sku: 'red' } }] };
  };
  const agent = new Agent({ tools, model });
  assert.equal(await agent.run('Stock?'), '12');
  quantity--;
  assert.equal(await agent.run('Stock?'), '11');
  assert.equal(calls, 2);
  const revoked = new Agent({
    tools,
    authorize: () => allowed,
    model(input) {
      if (input.review?.text) allowed = false;
      return model(input);
    },
  });
  await assert.rejects(revoked.run('Stock?'), /forbidden/);
  const invalid = new Agent({ tools, model: () => ({ calls: [{ name: 'stock', args: { sku: 1 } }] }) });
  await assert.rejects(invalid.run('Stock?'));
  assert.equal(calls, 3);
  console.log('Standalone Wasm read, fresh lookup, revocation and invalid arguments passed');
}
