import { expectTypeOf, test } from 'vitest';
import { z } from 'zod';
import { tool, type ActionContext, type ToolContext } from '../index.js';

test('only the action executor receives the write context', () => {
  const schema = { description: 'Stock', inputSchema: z.object({ sku: z.string() }) };
  tool({
    ...schema,
    kind: 'read',
    execute({ sku }, request) {
      expectTypeOf(request).toEqualTypeOf<ToolContext<undefined>>();
      expectTypeOf(request.toolCallId).toEqualTypeOf<string>();
      // @ts-expect-error Only writes have an idempotency key.
      void request.idempotencyKey;
      return { sku };
    },
  });
  tool({
    ...schema,
    kind: 'action',
    approve(_, request) {
      expectTypeOf(request).toEqualTypeOf<ToolContext<undefined>>();
      // @ts-expect-error The version is only supplied at dispatch.
      void request.expectedVersion;
      return true;
    },
    execute({ sku }, request) {
      expectTypeOf(request).toEqualTypeOf<ActionContext<undefined>>();
      return { sku, version: request.expectedVersion, key: request.idempotencyKey };
    },
  });
});
