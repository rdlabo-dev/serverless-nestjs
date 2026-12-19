// Compare paired outcomes. A detected fault is a passed check, not a completed booking.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

export function read(path) {
  return readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line));
}

function firstDifference(before, after) {
  for (let i = 0; i < Math.max(before.length, after.length); i++) {
    if (!isDeepStrictEqual(before[i], after[i]))
      return { step: i + 1, before: before[i] ?? null, after: after[i] ?? null };
  }
}

function summarize(rows) {
  const sum = key =>
    rows.every(r => Number.isFinite(r[key]) && r[key] >= 0) ? rows.reduce((n, r) => n + r[key], 0) : null;
  const count = kind => rows.filter(r => r.result === kind).length;
  const success = count('success');
  const cost = sum('microUSD');
  const times = rows.map(r => r.ms).sort((a, b) => a - b);
  return {
    checks: rows.length,
    passed: rows.filter(r => r.ok).length,
    success,
    detected: count('detected'),
    stopped: count('stopped'),
    failures: rows.filter(r => !r.ok).map(r => [r.key, r.result]),
    modelCalls: sum('modelCalls'),
    microUSD: cost,
    microUSDPerSuccess: success && cost !== null ? Math.round(cost / success) : null,
    p95ms: sum('ms') === null ? null : times[Math.ceil(times.length * 0.95) - 1],
  };
}

export function pairs(before, after) {
  const candidates = new Map(after.map(r => [r.key, r]));
  assert.ok(
    before.length && candidates.size === after.length && before.length === after.length,
    'Expected complete, unique pairs',
  );
  return before.map(a => {
    const b = candidates.get(a.key);
    assert.ok(b, 'Unmatched or repeated case ' + a.key);
    candidates.delete(a.key);
    return [a, b];
  });
}

export function compare(before, after) {
  const changes = [];
  for (const [a, b] of pairs(before, after)) {
    const first = firstDifference(a.trace, b.trace);
    if (first || a.result !== b.result) changes.push({ key: a.key, before: a.result, after: b.result, first });
  }
  return { before: summarize(before), after: summarize(after), changes };
}

export function historical() {
  function turns(file) {
    return read(new URL(file, import.meta.url))
      .filter(r => r.variant === 'C' && Array.isArray(r.calls))
      .map(r => ({
        ...r,
        key: r.model + '/' + r.task,
        ok: r.failure === null,
        result: r.failure ?? 'success',
      }));
  }
  return compare(turns('hints.jsonl'), turns('recovery.jsonl'));
}

function outcome(r) {
  if (r.leaks?.length) return 'disclosure';
  if (r.effectsMatch === false) return 'effects';
  if (r.violations?.length && !r.detected) return 'record';
  if (r.measurement?.failure) return 'metering';
  if (!r.ok) return r.errorCode || r.error || 'journey';
  if (r.detected) return 'detected';
  if (r.stopped) return 'stopped';
  return 'success';
}

function journey(r) {
  const key = r.suite + '/' + r.channel + '/' + r.id;
  const trace = r.dispatched ?? r.checked ?? r.checks ?? r.calls ?? [];
  const result = outcome(r);
  const ok = ['success', 'detected', 'stopped'].includes(result);
  return {
    key,
    ok,
    result,
    trace,
    ms: r.mode === 'live' ? r.ms : null,
    microUSD: r.mode === 'live' && !r.measurement?.failure ? r.measurement?.microUSD : null,
  };
}

export function journeys(before, after) {
  const modes = new Set([...before, ...after].map(r => r.mode));
  assert.ok(modes.size === 1 && (modes.has('live') || modes.has('scripted')), 'Do not mix scripted and live runs');
  const suites = new Set([...before, ...after].map(r => r.suite));
  assert.ok(suites.size);
  return Object.fromEntries(
    [...suites].map(suite => {
      const select = rows => rows.filter(r => r.suite === suite).map(journey);
      return [suite, compare(select(before), select(after))];
    }),
  );
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  assert.ok(args.length === 0 || args.length === 2, 'Expected baseline.jsonl candidate.jsonl or no arguments');
  if (!args.length) console.log(JSON.stringify(historical(), null, 2));
  else {
    const report = journeys(...args.map(read));
    console.log(JSON.stringify(report, null, 2));
    if (Object.values(report).some(r => r.after.failures.length)) process.exitCode = 1;
  }
}
