import { pairs } from './journeys/contrast.mjs';

// Compare whole turns, including the work spent on unsuccessful attempts.
export function impact(rows, summary) {
  const select = mode => rows.filter(r => r.mode === mode).map(r => ({ key: r.id, success: r.success }));
  const results = Object.fromEntries(summary.map(s => [s.mode, s]));
  function difference(from, to) {
    const matched = pairs(select(from), select(to));
    const improved = [];
    const regressed = [];
    for (const [a, b] of matched) {
      if (a.success !== b.success) (b.success ? improved : regressed).push(a.key);
    }
    const delta = key => {
      const a = results[from][key],
        b = results[to][key];
      return Number.isFinite(a) && Number.isFinite(b) ? b - a : null;
    };
    const n = matched.length;
    const gain = improved.length - regressed.length;
    const tokens = delta('tokens');
    return {
      from,
      to,
      n,
      improved,
      regressed,
      improvementRate: improved.length / n,
      regressionRate: regressed.length / n,
      netPercentagePoints: (100 * gain) / n,
      modelCalls: delta('modelCalls'),
      tokens,
      cost: delta('cost'),
      extraTokensPerNetSuccess: gain > 0 && tokens !== null ? tokens / gain : null,
    };
  }
  const controls = summary.map(r => r.mode).filter(m => m !== 'agent-reviewed' && m !== 'sdk');
  return [
    difference('sdk', 'agent-reviewed'),
    ...controls.map(m => difference('sdk', m)),
    ...controls.filter(m => m !== 'sdk-repeat').map(m => difference(m, 'agent-reviewed')),
  ];
}
