import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { reference } from '../baseline.mjs';
import { catalog, drive, initSync, Turn } from '../dist/host.js';

initSync({ module: readFileSync('dist/turn_probe_bg.wasm') });

// Each native process consumes the same sequence of receipts. Compare every
// request to Wasm, including proposals, reviews, approvals and the final cost.
const [host, command, ...args] = process.argv.slice(2);
let steps = 0;
function check(limit, receipts, expected) {
  const input = [catalog, ...receipts, ''].join('\n');
  const result = execFileSync(command, [...args, String(limit)], { input, encoding: 'utf8' });
  const requests = result.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(requests, expected);
  steps += requests.length;
}

for (const { scenario } of reference) {
  const receipts = [], expected = [];
  await drive(scenario, (receipt, reply) => {
    receipts.push(receipt);
    expected.push(JSON.parse(reply));
  });
  check(scenario.maxSteps ?? 5, receipts, expected);
}

// JNI modified UTF-8 would corrupt non-BMP text. Include an escaped NUL.
const receipts = [null, { text: '赤ワイン 🍷\u0000' }, 'accept'].map(value => JSON.stringify({ value }));
const turn = new Turn(1, catalog);
try {
  check(1, receipts, receipts.map(input => JSON.parse(turn.step(input))));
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
console.log(host, reference.length, 'journeys + UTF-8 + step limits,', steps, 'matching requests');
