import policy from '../../sdk/typescript/core/dist/loop/policy.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { reference } from '../../eval/turn/baseline.mjs';
import { catalog, drive, initSync, Turn } from '../../eval/turn/dist/host.js';

initSync({ module: readFileSync('../eval/turn/dist/turn_probe_bg.wasm') });

// Each native process consumes the same sequence of receipts. Compare every
// request to Wasm, including proposals, reviews, approvals and the final cost.
const [host, command, ...args] = process.argv.slice(2);
let steps = 0;
function check(limit, receipts, expected, tools = catalog) {
  const input = [tools, ...receipts, ''].join('\n');
  const result = execFileSync(command, [...args, String(limit)], { input, encoding: 'utf8' });
  const requests = result
    .trimEnd()
    .split('\n')
    .map(line => JSON.parse(line));
  assert.deepEqual(requests, expected);
  steps += requests.length;
}

for (const { scenario } of reference) {
  const receipts = [],
    expected = [];
  await drive(scenario, (receipt, reply) => {
    receipts.push(receipt);
    expected.push(JSON.parse(reply));
  });
  check(scenario.maxSteps ?? policy.defaultSteps, receipts, expected);
}

// A stopped process leaves the acquired claim behind. Replay it in a new
// process, including the same scope, without another model or write request.
const { tool, input, parameters, initialPreview } = JSON.parse(
  readFileSync('../test/fixtures/tool-contract/approval.v1.json'),
);
const actions = JSON.stringify([
  {
    name: tool,
    kind: 'action',
    contractVersion: '1',
    parameters,
  },
]);
const call = { name: tool, args: input };
const pending = {
  operation: 'op',
  question: 'book',
  budgetScope: 'shop',
  state: 'pending',
  contractVersion: '1',
  call,
  previewResult: initialPreview,
};
const claimed = { ...pending, state: 'claimed' };
function resume(saved, budgetScope, ...values) {
  const start = { value: null, operation: 'op', journal: { question: 'book', saved, budgetScope } };
  const lines = [start, ...values.map(value => ({ value }))].map(row => JSON.stringify(row));
  const replay = new Turn(0, actions);
  try {
    const requests = lines.map(line => JSON.parse(replay.step(line)));
    check(0, lines, requests, actions);
    return requests;
  } finally {
    replay.free();
  }
}
const facts = { authorized: true, valid: true, revision: initialPreview.revision };
const [preview, approval, claim] = resume(pending, 'shop', initialPreview, { approved: pending, ...facts });
assert.deepEqual(preview.preview, call);
assert.deepEqual(approval.pending, pending);
assert.deepEqual(claim.claim, claimed);
for (const saved of [pending, claimed]) {
  const incomplete = { ...saved };
  delete incomplete.previewResult;
  assert.equal(resume(incomplete, 'shop')[0].stop, 'thread_conflict');
  for (const scope of [undefined, 'other']) assert.equal(resume(saved, scope)[0].stop, 'thread_conflict');
}
const recovery = resume(claimed, 'shop', { status: 'completed', text: 'Updated' });
assert.deepEqual(recovery[0].reconcile, call);
assert.equal(recovery[1].complete, 'Updated');
for (const request of recovery) assert.ok(!request.generate && !request.execute && !request.claim);

// JNI modified UTF-8 would corrupt non-BMP text. Include an escaped NUL.
const receipts = [null, { text: '赤ワイン 🍷\u0000' }, 'accept'].map(value => JSON.stringify({ value }));
const turn = new Turn(1, catalog);
try {
  check(
    1,
    receipts,
    receipts.map(input => JSON.parse(turn.step(input))),
  );
} finally {
  turn.free();
}
// Hosts accept the full uint32 range, including recovery-only turns.
for (const limit of [0, 2 ** 31, 2 ** 32 - 1]) {
  const boundary = new Turn(limit, catalog);
  try {
    check(limit, [receipts[0]], [JSON.parse(boundary.step(receipts[0]))]);
  } finally {
    boundary.free();
  }
}
console.log(host, reference.length, 'journeys + journal recovery + UTF-8 + step limits,', steps, 'matching requests');
