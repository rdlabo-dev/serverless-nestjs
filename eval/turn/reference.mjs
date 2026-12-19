// Frozen output of baseline.mjs at the reference revision, verified again
// from a clean Git archive by pack-baseline.mjs. Never regenerate on a candidate.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

export const baseline = 'e380600de2bc0bc595467709381374a405f1007d';
export const referenceSha256 = 'ebe572eba911cda7d3f90d050f3488073268d45aa55b2726b702955f7b3a9c78';
// Independently derived from the verified e380600 archive with the reviewed
// prompt catalog. Only declined reads, the blocker and review rubrics change.
// The scenario, actions, approvals, outcomes and charges remain frozen.
export const reviewTraceSha256 = 'c495b9954b5915d2599dee295dd402a5be534bb7b9b47c461aad5e2695327d52';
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
