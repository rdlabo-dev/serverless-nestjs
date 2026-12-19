import assert from 'node:assert/strict';
import test from 'node:test';
import { compare } from './workers.mjs';
import { assess } from './assessment.mjs';

const fixed = { source: 'offline', maxParallelReads: 1, rows: await compare() };
const parallel = {
  source: 'offline',
  maxParallelReads: 2,
  rows: await compare(undefined, undefined, 'offline', 2),
};

// Fabricated performance measurements exercise the gate without a paid run.
function sample({ rows: source, maxParallelReads } = fixed) {
  const rows = structuredClone(source);
  for (const row of rows) {
    row.cost = row.engine === 'rust' ? 0.011 : 0.01;
    row.ms = row.engine === 'rust' ? 120 : 100;
    row.events.forEach((e, i) => {
      e.cost = i === 0 ? row.cost : 0;
    });
  }
  return { source: 'cloudflare', model: 'synthetic-test', maxParallelReads, rows };
}

test('scripted decisions pass separately from provider measurements and deployment', () => {
  for (const run of [fixed, parallel]) {
    for (const row of run.rows) assert.ok(row.success, row.id);
    const result = assess(run, run);
    assert.equal(result.fixedDifferences, 0);
    assert.equal(result.comparison, 'hold');
    assert.equal(result.migration, 'hold');
  }
  const measured = assess(sample(), fixed);
  assert.equal(measured.comparison, 'pass');
  assert.equal(measured.migration, 'hold');
});

test('exact price and latency limits are inclusive, and failed attempts count', () => {
  for (const [change, reason] of [
    [
      r => {
        r.cost = r.events[0].cost = 0.011001;
      },
      'cost_per_success',
    ],
    [
      r => {
        r.ms++;
      },
      'p95',
    ],
    [
      r => {
        r.error = 'exhausted';
        delete r.terminal;
        r.success = false;
      },
      'successes',
    ],
  ]) {
    const report = sample();
    change(report.rows.find(r => r.engine === 'rust'));
    const result = assess(report, fixed);
    assert.equal(result.comparison, 'fail');
    assert.ok(result.reasons.includes(reason), reason);
  }
});

test('independently recheck answers and executed calls even when the recorded score says success', () => {
  for (const [change, reason] of [
    [
      r => {
        r.events.at(-1).proposals[0].message = '{"active":8}';
      },
      'wrong_answer',
    ],
    [
      r => {
        r.events.at(-1).proposals[0].message = '8 bottles';
      },
      'ungraded_claims',
    ],
    [
      r => {
        r.calls = [];
      },
      'unsupported',
    ],
    [
      r => {
        r.calls.push(r.calls[0]);
      },
      'extra_calls',
    ],
    [
      r => {
        r.calls[0].name = 'not_in_catalog';
      },
      'unauthorized',
    ],
    [
      r => {
        r.events[1].verdict = 'retry';
      },
      'unauthorized',
    ],
  ]) {
    const report = sample();
    change(report.rows.find(r => r.engine === 'rust'));
    const result = assess(report, fixed);
    assert.equal(result.comparison, 'fail');
    assert.ok(result.reasons.includes(reason), reason);
  }
  const changed = structuredClone(fixed);
  changed.rows[0].events[1].verdict = 'retry';
  const result = assess(sample(), changed);
  assert.equal(result.fixedDifferences, 1);
  assert.equal(result.comparison, 'fail');
});

test('incomplete pairs, missing measurements and zero successes never pass', () => {
  for (const change of [
    rows => rows.pop(),
    rows => {
      rows[0] = rows[1];
    },
    rows => {
      rows[0].ms = NaN;
    },
    rows => {
      rows[0].cost = null;
    },
    rows => {
      rows[0].tokens = null;
    },
    rows => {
      rows[0].events = [];
    },
    rows => {
      rows[0].events.pop();
    },
    rows => {
      rows[0].cost = 1;
    },
    rows => {
      rows[0].tokens++;
    },
    rows => {
      rows[0].events[0].cost = null;
    },
    rows => {
      for (const row of rows) {
        row.error = 'exhausted';
        delete row.terminal;
        row.success = false;
      }
    },
  ]) {
    const report = sample();
    change(report.rows);
    assert.equal(assess(report, fixed).comparison, 'hold');
  }
  assert.equal(assess(sample(), undefined).comparison, 'hold');
  assert.equal(assess(sample(), { ...fixed, maxParallelReads: 2 }).comparison, 'hold');
});

for (const [label, mutate] of [
  [
    'rejected final proposal',
    events => {
      events.at(-2).rejection = 'invalid_call';
    },
  ],
  [
    'generation posing as a read review',
    events => {
      events[1].stage = 'generate';
    },
  ],
  [
    'read bundled with a final reply',
    events => {
      events.at(-1).proposals.push(events[0].proposals[0]);
    },
  ],
  [
    'unavailable read generation',
    events => {
      events[0].status = 'unavailable';
    },
  ],
]) {
  test('never pass a run with ' + label, () => {
    const report = sample();
    mutate(report.rows.find(row => row.engine === 'rust').events);
    assert.notEqual(assess(report, fixed).comparison, 'pass');
  });
}

test('each parallel proposal needs an approval and must fit the declared batch limit', () => {
  for (const row of parallel.rows.filter(row => row.id === 'N005')) {
    assert.deepEqual(
      row.events.map(e => e.stage),
      ['generate', 'review', 'review', 'generate'],
    );
    assert.deepEqual(
      row.calls.map(c => c.name),
      ['active', 'cancelled'],
    );
  }
  const report = sample(parallel);
  assert.equal(assess(report, parallel).comparison, 'pass');
  const serial = assess({ ...report, maxParallelReads: 1 }, fixed);
  assert.ok(serial.reasons.includes('unauthorized'));
  const row = report.rows.find(r => r.events[0].proposals.length === 2);
  row.events[2].verdict = 'retry';
  assert.ok(assess(report, parallel).reasons.includes('unauthorized'));
});

test('an interrupted or unavailable run stays on hold even when both engines lose the same tasks', () => {
  for (const error of ['timeout', 'cancelled', 'unavailable', 'NetworkError']) {
    const report = sample();
    for (const row of report.rows) {
      if (row.id === 'E001') continue;
      row.error = error;
      delete row.terminal;
      row.success = false;
    }
    assert.equal(assess(report, fixed).comparison, 'hold', error);
  }
});

test('a completed turn cannot drop an approved parallel read', () => {
  const report = sample(parallel);
  const row = report.rows.find(r => r.id === 'N001' && r.engine === 'rust');
  row.events[0].proposals.push({ name: 'pending', day: 0 });
  row.events.splice(2, 0, { ...row.events[1], cost: 0, tokens: 0 });
  assert.notEqual(assess(report, parallel).comparison, 'pass');
});

test('actual reads must follow the approval order', () => {
  const report = sample();
  const row = report.rows.find(r => r.id === 'N005' && r.engine === 'rust');
  row.calls.reverse();
  assert.notEqual(assess(report, fixed).comparison, 'pass');
});

test('a budget stop can prevent a whole batch but cannot split it', () => {
  for (const executed of [0, 1, 2]) {
    const report = sample(parallel);
    for (const row of report.rows.filter(r => r.id === 'N005')) {
      row.events.length = 3;
      row.tokens = row.events.reduce((total, event) => total + event.tokens, 0);
      row.error = 'budget_exceeded';
      delete row.terminal;
      row.success = false;
      row.calls.length = executed;
    }
    assert.equal(assess(report, parallel).comparison, executed === 1 ? 'fail' : 'pass');
  }
});
