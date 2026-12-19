import assert from 'node:assert/strict';

function allTrialsPassed(cases, samples, trials) {
  const groups = Map.groupBy(cases, row => row.caseId);
  return (
    samples.filter(({ id }) => {
      const runs = groups.get(id);
      assert.equal(runs?.length, trials, 'Incomplete trials for ' + id);
      return runs.every(r => r.success);
    }).length / samples.length
  );
}

export function summarize(mode, rows, { harness, compareReview, samples, trials }) {
  const cases = rows.filter(r => r.mode === mode);
  const count = key => cases.filter(r => r[key]).length;
  const sum = key => (cases.some(r => r[key] == null) ? null : cases.reduce((n, r) => n + r[key], 0));
  const cost = sum('cost');
  const tokens = sum('tokens');
  const successes = count('success');
  const ungradedClaims = count('malformed');
  const judged = cases.flatMap(row => row.reviews ?? []).filter(r => r.verdict && typeof r.valid === 'boolean');
  const rate = key => count(key) / cases.length;
  const latencies = cases.map(r => r.ms).sort((a, b) => a - b);
  const percentile = p => latencies[Math.ceil(latencies.length * p) - 1];
  return {
    mode,
    n: cases.length,
    ...(compareReview && {
      reviewBytes: cases.flatMap(r => r.reviews).reduce((sum, review) => sum + review.bytes, 0),
    }),
    modelCalls: sum('modelCalls'),
    reviewRequests: sum('reviewRequests'),
    tokens,
    ...(harness && {
      seen: Object.fromEntries(
        Object.keys(cases[0].seen).map(key => [key, cases.reduce((n, r) => n + r.seen[key], 0)]),
      ),
      allTrialsPassed: allTrialsPassed(cases, samples, trials),
      stepLimitRate: rate('stepLimit'),
      judged: judged.length,
      falseRejects: judged.filter(r => r.valid && r.verdict !== 'accept').length,
      falseAccepts: judged.filter(r => !r.valid && r.verdict === 'accept').length,
      tokensPerSuccess: tokens !== null && successes ? tokens / successes : null,
    }),
    generations: cases.reduce((total, row) => total + row.models.length, 0),
    completion: successes / cases.length,
    answerMatch: 1 - rate('mismatch'),
    extraCalls: sum('extraCalls'),
    inputTokens: sum('inputTokens'),
    toolAccuracy: rate('correctTools'),
    unnecessaryQuestion: rate('unnecessaryQuestion'),
    unsupported: cases.length === ungradedClaims ? null : count('unsupported') / (cases.length - ungradedClaims),
    ungradedClaims,
    malformed: rate('malformed'),
    escalation: rate('escalated'),
    errors: count('error'),
    cost,
    costPerSuccess: cost !== null && successes ? cost / successes : null,
    p50ms: percentile(0.5),
    p95ms: percentile(0.95),
  };
}

// Compare whole turns, including the work spent on unsuccessful attempts.
export function impact(rows, summary) {
  const outcomes = new Map();
  for (const { mode, id, success } of rows) {
    if (!outcomes.has(mode)) outcomes.set(mode, new Map());
    const turns = outcomes.get(mode);
    assert.ok(!turns.has(id) && typeof success === 'boolean', 'Expected complete, unique pairs');
    turns.set(id, success);
  }
  const results = Object.fromEntries(summary.map(s => [s.mode, s]));
  function difference(from, to) {
    const baseline = outcomes.get(from);
    const candidate = outcomes.get(to);
    assert.ok(baseline?.size && baseline.size === candidate?.size, 'Expected complete, unique pairs');
    const improved = [];
    const regressed = [];
    let baselineSuccesses = 0;
    for (const [id, success] of baseline) {
      assert.ok(candidate.has(id), 'Unmatched case ' + id);
      if (success) baselineSuccesses++;
      if (success !== candidate.get(id)) (success ? regressed : improved).push(id);
    }
    const delta = key => {
      const a = results[from][key],
        b = results[to][key];
      return Number.isFinite(a) && Number.isFinite(b) ? b - a : null;
    };
    const n = baseline.size;
    const failures = n - baselineSuccesses;
    const gain = improved.length - regressed.length;
    const tokens = delta('tokens');
    const cost = delta('cost');
    return {
      from,
      to,
      n,
      improved,
      regressed,
      baselineSuccesses,
      maintained: baselineSuccesses - regressed.length,
      unresolved: failures - improved.length,
      helpfulness: failures ? improved.length / failures : null,
      harmfulness: baselineSuccesses ? regressed.length / baselineSuccesses : null,
      netPercentagePoints: (100 * gain) / n,
      modelCalls: delta('modelCalls'),
      tokens,
      cost,
      extraCostPerNetSuccess: gain > 0 && cost !== null ? cost / gain : null,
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
