import { readFileSync } from 'node:fs';

for (const path of process.argv.slice(2)) {
  const report = JSON.parse(readFileSync(path, 'utf8'));
  const { suite, source, trials, attempts, summary, impact } = report;
  console.log('### ' + suite + ' · ' + source + ' · ' + trials + ' trial(s) · ' + attempts + ' model calls\n');
  if (source === 'scripted-replay') console.log('Synthetic outcomes and tokens. Use only to verify the evaluation.\n');
  console.log('| Mode | Success | Errors | Calls | Tokens | Tokens/success | USD/success | p95 ms |');
  console.log('|---|---:|---:|---:|---:|---:|---:|---:|');
  for (const s of summary)
    console.log(
      '| ' +
        [
          s.mode,
          Math.round(s.completion * s.n) + '/' + s.n,
          s.errors,
          s.modelCalls,
          s.tokens,
          s.tokensPerSuccess?.toFixed(1),
          s.costPerSuccess?.toFixed(6),
          s.p95ms,
        ]
          .map(v => v ?? '—')
          .join(' | ') +
        ' |',
    );
  console.log('\n| From → to | Improved | Regressed | Net pp | Δ calls | Δ tokens | Δ tokens/net win |');
  console.log('|---|---|---|---:|---:|---:|---:|');
  for (const d of impact)
    console.log(
      '| ' +
        [
          d.from + ' → ' + d.to,
          d.improved.join(', ') || '—',
          d.regressed.join(', ') || '—',
          d.netPercentagePoints.toFixed(1),
          d.modelCalls,
          d.tokens,
          d.extraTokensPerNetSuccess?.toFixed(1),
        ]
          .map(v => v ?? '—')
          .join(' | ') +
        ' |',
    );
  console.log('');
}
