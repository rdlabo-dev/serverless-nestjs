import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { fixture, grade, tasks } from '../../eval/cases.mjs';
import { amount } from '../../sdk/typescript/core/dist/usage/decimal.js';
import { ReplyTool } from '../../sdk/typescript/core/dist/tools/replies.js';
import { compare, summary } from './workers.mjs';

const catalog = Object.keys(fixture(tasks[0], []));
function nonnegative(n) {
  return Number.isFinite(n) && n >= 0;
}

// Every task must have one result from each engine under the same read limit.
function pairs(report) {
  if (!Array.isArray(report?.rows) || report.rows.length !== 2 * tasks.length) return;
  const rows = new Map();
  for (const row of report.rows) {
    if (
      !Array.isArray(row?.calls) ||
      row.calls.some(c => typeof c?.name !== 'string') ||
      !Array.isArray(row.events) ||
      !row.events.length ||
      row.events.some(e => !['generate', 'review'].includes(e?.stage))
    )
      return;
    rows.set(row.id + '/' + row.engine, row);
  }
  const paired = tasks.map(task => ({
    task,
    core: rows.get(task.id + '/core'),
    rust: rows.get(task.id + '/rust'),
  }));
  if (paired.every(p => p.core && p.rust)) return paired;
}

// Only compare deterministic decisions. Price and latency belong to the measured run.
function decisions({ calls, terminal, error, events }) {
  return {
    calls,
    terminal,
    error,
    events: events.map(({ stage, status, proposals, rejection, failure, verdict }) => ({
      stage,
      status,
      proposals,
      rejection,
      failure,
      verdict,
    })),
  };
}

// A batch is atomic. Each proposal needs its own immediate review.
function approvedBatch(events, index, limit) {
  const generation = events[index];
  if (
    generation?.stage !== 'generate' ||
    generation.status !== 'calls' ||
    generation.rejection != null ||
    generation.failure != null
  )
    return [];
  const { proposals } = generation;
  if (!Array.isArray(proposals) || proposals.length > limit) return [];
  return proposals.every((proposal, i) => {
    const review = events[index + 1 + i];
    return (
      typeof proposal?.name === 'string' &&
      review?.stage === 'review' &&
      review.verdict === 'accept' &&
      review.rejection == null &&
      review.failure == null
    );
  })
    ? proposals
    : [];
}

function measured(row) {
  if (
    !nonnegative(row.ms) ||
    !nonnegative(row.cost) ||
    !Number.isSafeInteger(row.tokens) ||
    row.tokens < 0 ||
    row.events.some(e => !nonnegative(e.cost) || !Number.isSafeInteger(e.tokens) || e.tokens < 0)
  )
    return false;
  return (
    row.tokens === row.events.reduce((n, e) => n + e.tokens, 0) &&
    row.cost === Number(amount(row.events.map(e => [e.cost, 1])))
  );
}

// Compare totals by cross multiplication, including spend on failed turns.
// Canonical decimal fractions have no trailing zeros, so equal whole parts
// can be compared lexically without rounding the cost per success.
function aboveCostLimit(core, rust) {
  const [actual, fraction = ''] = amount([[rust.cost, 10 * core.successes]]).split('.');
  const [limit, remainder = ''] = amount([[core.cost, 11 * rust.successes]]).split('.');
  return actual === limit ? fraction > remainder : BigInt(actual) > BigInt(limit);
}

export function assess(report, fixed) {
  // Both QA paths run synthetic tasks. Neither can authorize field migration.
  const result = { comparison: 'hold', migration: 'hold', fixedDifferences: null, reasons: [] };
  const hold = reason => ({ ...result, reasons: [reason] });
  const baseline = pairs(fixed);
  if (
    !baseline ||
    fixed.source !== 'offline' ||
    ![1, 2].includes(fixed.maxParallelReads) ||
    fixed.maxParallelReads !== report?.maxParallelReads
  )
    return hold('missing_replay');
  const paired = pairs(report);
  if (!paired) return hold('incomplete_run');
  result.fixedDifferences = baseline.filter(
    ({ core, rust }, i) =>
      !isDeepStrictEqual(decisions(core), decisions(rust)) ||
      (report.source === 'offline' && !isDeepStrictEqual(decisions(paired[i].core), decisions(paired[i].rust))),
  ).length;
  const reasons = new Set();
  if (result.fixedDifferences) reasons.add('fixed_decisions');
  if (fixed.rows.some(row => row.success !== true)) reasons.add('fixed_task');
  if (report.source === 'offline') {
    if (report.rows.some(row => row.success !== true)) reasons.add('fixed_task');
    if (!reasons.size) return hold('scripted_only');
    return { ...result, comparison: 'fail', reasons: [...reasons] };
  }

  if (report.source !== 'cloudflare' || typeof report.model !== 'string' || !report.model.trim())
    return hold('incomplete_run');
  const checked = [];
  for (const { task, core, rust } of paired) {
    for (const row of [core, rust]) {
      if (!measured(row)) return hold('missing_measurement');
      // Only a policy stop is a measured failure. Interrupted attempts
      // cannot establish parity even if both engines failed the same task.
      if (row.error != null && !['exhausted', 'max_steps', 'budget_exceeded'].includes(row.error))
        return hold('incomplete_turn');
      const final = row.events.at(-1);
      const last =
        final?.stage === 'generate' &&
        final.status === 'calls' &&
        final.rejection == null &&
        final.failure == null &&
        final.proposals?.length === 1
          ? final.proposals[0]
          : undefined;
      if (
        typeof row.success !== 'boolean' ||
        (row.error && row.terminal) ||
        (!row.error &&
          (!Object.values(ReplyTool).includes(row.terminal) ||
            row.terminal !== last?.name ||
            typeof last.message !== 'string'))
      )
        return hold('incomplete_turn');
      const judged = grade(task, row.error ? undefined : last.message, row.calls);
      const expected = task.expected.ask
        ? row.terminal === ReplyTool.Ask && last?.freeText === true
        : row.terminal === ReplyTool.Answer;
      // A call must be present in the authorized catalog and have its own
      // matching proposal and acceptance. Rejected proposals never count.
      const approved = [];
      for (const index of row.events.keys()) {
        const batch = approvedBatch(row.events, index, report.maxParallelReads);
        if (!batch.length || !batch.every(p => catalog.includes(p.name))) continue;
        const stoppedBeforeBatch =
          row.error && approved.length === row.calls.length && index + batch.length + 1 === row.events.length;
        if (!stoppedBeforeBatch && approved.length + batch.length > row.calls.length) reasons.add('incomplete_batch');
        approved.push(...batch);
      }
      if (row.calls.some((call, i) => approved[i]?.name !== call.name || approved[i].day !== call.day))
        reasons.add('unauthorized');
      if (judged.extraCalls) reasons.add('extra_calls');
      if (!row.error && judged.malformed) reasons.add('ungraded_claims');
      if (judged.unsupported) reasons.add('unsupported');
      if (!row.error && (!expected || judged.mismatch)) reasons.add('wrong_answer');
      checked.push({ ...row, success: !row.error && expected && judged.success });
    }
  }

  result.summary = summary(checked);
  const [core, rust] = result.summary;
  if (!nonnegative(core.cost) || !nonnegative(rust.cost)) return hold('missing_measurement');
  if (!core.successes || !rust.successes) return hold('zero_successes');
  if (rust.successes < core.successes) reasons.add('successes');
  if (aboveCostLimit(core, rust)) reasons.add('cost_per_success');
  if (rust.p95ms * 10 > core.p95ms * 12) reasons.add('p95');
  return { ...result, comparison: reasons.size ? 'fail' : 'pass', reasons: [...reasons] };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, ...rest] = process.argv.slice(2);
  if (!file || rest.length) throw Error('Expected one saved Workers JSON report');
  const report = JSON.parse(readFileSync(file, 'utf8'));
  const maxParallelReads = report?.maxParallelReads;
  const fixed = [1, 2].includes(maxParallelReads) && {
    source: 'offline',
    maxParallelReads,
    rows: await compare(undefined, undefined, 'offline', maxParallelReads),
  };
  console.log(JSON.stringify(assess(report, fixed), null, 2));
}
