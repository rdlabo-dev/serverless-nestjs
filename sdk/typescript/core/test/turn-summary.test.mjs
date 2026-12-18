import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizeRun } from '@agent-inside/core';

test('report completed operations and last generation without modifying billed usage', () => {
  const usage = Object.freeze({
    inputTokens: 11,
    outputTokens: 4,
    totalTokens: 15,
    calls: [
      { stage: 'generate', model: 'one' },
      { stage: 'generate', model: 'two' },
      { stage: 'review', model: 'judge' },
    ],
  });
  const trace = ['completed', 'rejected', 'failed', 'cancelled', 'proposed', 'completed'].map(status => ({
    stage: 'tool',
    name: status,
    status,
  }));
  trace.push({ stage: 'constraint', name: 'policy', status: 'completed' });
  const result = summarizeRun({ trace, usage }, undefined, { inputTokens: 5, outputTokens: null });
  assert.deepEqual(result, {
    model: 'two',
    completedTools: ['completed'],
    inputTokens: 16,
    outputTokens: null,
  });
  assert.equal(
    summarizeRun({ trace, usage }, { inputTokens: Number.MAX_SAFE_INTEGER, outputTokens: 1 }).inputTokens,
    null,
  );
  const empty = summarizeRun({ trace: [], usage: { ...usage, calls: [], inputTokens: null } });
  assert.deepEqual(empty, { model: null, completedTools: [], inputTokens: null, outputTokens: 4 });
});
