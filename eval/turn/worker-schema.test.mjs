import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tool } from '@agent-inside/core';
import { z } from 'zod';
import { replay } from '../../eval/replay.mjs';
import { direct } from './direct.mjs';

test('a daily read retains the original date and time checks before review and dispatch', async () => {
  const reads = [],
    reviews = [],
    offered = [];
  const time = z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .nullable();
  const daily = tool({
    kind: 'read',
    description: 'Count bookings',
    inputSchema: z.strictObject({ date: z.iso.date(), fromTime: time, toTime: time }),
    execute(args) {
      reads.push(args);
      return 3;
    },
  });
  const valid = { date: '2028-02-29', fromTime: '19:00', toTime: null };
  const steps = [{ ...valid, date: '2027-02-29' }, { ...valid, fromTime: '24:00' }, valid];
  const provider = replay(
    {
      next(body) {
        offered.push(body.tools.find(t => t.name === 'daily')?.parameters);
        return steps.length ? { name: 'daily', args: steps.shift() } : { text: '3' };
      },
      review({ calls }) {
        if (calls) reviews.push(calls[0].args);
        return 'accept';
      },
    },
    true,
  );
  const result = await direct({
    provider,
    tools: { daily },
    question: 'Count bookings',
    instructions: 'Count bookings.',
    limits: { maxSteps: 4 },
    signal: new AbortController().signal,
  });
  assert.equal(result.text, '3');
  assert.deepEqual(reviews, [valid]);
  assert.deepEqual(reads, [valid]);
  assert.equal(offered[0].properties.date.anyOf[0].format, 'date');
  assert.equal(typeof offered[0].properties.fromTime.anyOf[0].pattern, 'string');
});

test('read schema projection keeps unknown assertions, property names and bounds', async () => {
  const { readParameters } = await import('./worker-schema.mjs');
  const item = { type: 'string', minLength: 3, pattern: '^abc', extension: 'unsupported' };
  const schema = {
    type: 'object',
    properties: {
      pattern: { type: 'array', items: item },
      format: { type: 'integer', format: 'unknown' },
    },
    additionalProperties: false,
  };
  assert.deepEqual(readParameters(schema), {
    type: 'object',
    properties: {
      pattern: { type: 'array', items: { type: 'string', minLength: 3, extension: 'unsupported' } },
      format: { type: 'integer', format: 'unknown' },
    },
    additionalProperties: false,
  });
  assert.equal(item.pattern, '^abc');
});
