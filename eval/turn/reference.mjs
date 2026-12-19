// Frozen output of baseline.mjs at the reference revision, verified again
// from a clean Git archive by pack-baseline.mjs. Never regenerate on a candidate.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

export const baseline = 'e380600de2bc0bc595467709381374a405f1007d';
export const referenceSha256 = 'ebe572eba911cda7d3f90d050f3488073268d45aa55b2726b702955f7b3a9c78';
// This digest belongs to the archived SDK. The current operation-only
// policy checks explicit calls, tiers, offers and charges in cases.json.
export function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

export function traceHash(rows) {
  const trace = rows.map(({ scenario, expected }) => ({ scenario, expected }));
  return sha256(JSON.stringify(trace));
}

export function checkReference(rows) {
  assert.equal(traceHash(rows), referenceSha256, 'Replay diverged from the frozen TypeScript baseline');
}
