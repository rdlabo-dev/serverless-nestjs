import { readFileSync } from 'node:fs';

function rate(value, count, total) {
  return value == null ? '—' : count + '/' + total + ' (' + (100 * value).toFixed(1) + '%)';
}

function table(header, rows) {
  const line = cells => console.log('| ' + cells.map(v => v ?? '—').join(' | ') + ' |');
  line(header);
  line(header.map((_, i) => (i ? '---:' : '---')));
  for (const row of rows) line(row);
  console.log('');
}

for (const path of process.argv.slice(2)) {
  const { suite, source, trials, attempts, summary, impact } = JSON.parse(readFileSync(path, 'utf8'));
  console.log(`### ${suite} · ${source} · ${trials} trial(s) · ${attempts} model calls\n`);
  if (source === 'scripted-replay') console.log('Synthetic outcomes and tokens. Use only to verify the evaluation.\n');
  table(
    [
      'Mode',
      'Success',
      'pass^' + trials,
      'Errors',
      'Extra reads',
      'Step limit',
      'Judged',
      'False reject',
      'False accept',
      'Calls',
      'Tokens',
      'Tokens/success',
      'USD/success',
      'p50 ms',
      'p95 ms',
    ],
    summary.map(s => [
      s.mode,
      Math.round(s.completion * s.n) + '/' + s.n,
      (s.allTrialsPassed * 100).toFixed(1) + '%',
      s.errors,
      s.extraCalls,
      s.stepLimitRate == null ? null : (100 * s.stepLimitRate).toFixed(1) + '%',
      s.judged,
      s.falseRejects,
      s.falseAccepts,
      s.modelCalls,
      s.tokens,
      s.tokensPerSuccess?.toFixed(1),
      s.costPerSuccess?.toFixed(6),
      s.p50ms,
      s.p95ms,
    ]),
  );
  table(
    [
      'From → to',
      'Maintained',
      'Unresolved',
      'Helpfulness',
      'Harmfulness',
      'Net pp',
      'Δ calls',
      'Δ tokens',
      'Δ USD',
      'Δ tokens/net win',
      'Δ USD/net win',
    ],
    impact.map(d => [
      d.from + ' → ' + d.to,
      d.maintained,
      d.unresolved,
      rate(d.helpfulness, d.improved.length, d.n - d.baselineSuccesses),
      rate(d.harmfulness, d.regressed.length, d.baselineSuccesses),
      d.netPercentagePoints.toFixed(1),
      d.modelCalls,
      d.tokens,
      d.cost?.toFixed(6),
      d.extraTokensPerNetSuccess?.toFixed(1),
      d.extraCostPerNetSuccess?.toFixed(6),
    ]),
  );
}
