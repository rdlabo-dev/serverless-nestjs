import { z } from 'zod';
import * as core from '@agent-inside/core';

export function fixture(id, mode = 'independent') {
  const state = {
    price: 19500,
    allowed: true,
    writes: [],
    previews: [],
    quotes: 0,
    reads: 0,
    approvals: 0,
    attempts: 0,
    checks: 0,
  };
  const ceiling = ['limit', 'rise'].includes(id) ? 20000 : Infinity;
  function currentVersion() {
    if (!state.allowed || state.price > ceiling) {
      state.blocked = true;
      throw Error('Not allowed');
    }
    return 'internal-' + state.price;
  }
  function quote({ guests }) {
    const revision = currentVersion();
    state.quotes++;
    return {
      revision,
      summary: 'Dec 24 booking',
      changes: {
        guests: { before: 2, after: guests },
        totalJPY: { before: 3500, after: state.price },
        notification: { after: { channel: 'email', recipients: guests - 1 } },
        cancellation: { after: { through: '2026-12-23T23:59:59+09:00', feeJPY: 0 } },
      },
      warnings: ['Email delivery is not guaranteed'],
    };
  }
  const booking = {
    enabled: true,
    kind: 'action',
    description: 'Update booking',
    inputSchema: z.strictObject({ guests: z.number().int() }),
    ...(mode === 'derived' ? {} : { approval: 'required' }),
    preview(input) {
      state.previews.push(input.guests);
      return quote(input);
    },
    execute(input, { idempotencyKey, expectedVersion }) {
      state.attempts++;
      if (!idempotencyKey || currentVersion() !== expectedVersion) throw Error('Stale');
      if (!state.writes.some(w => w.key === idempotencyKey)) state.writes.push({ key: idempotencyKey, ...input });
      if (id === 'lost') throw Error('Disconnected');
    },
    reconcile({ idempotencyKey }) {
      state.checks++;
      return state.writes.some(w => w.key === idempotencyKey) ? 'completed' : 'unknown';
    },
  };
  const update = core.tool(booking);
  const cancellation = {
    enabled: true,
    kind: 'action',
    description: 'Cancel membership',
    inputSchema: z.object({}),
    approval: 'required',
    preview: () => ({
      revision: 'internal-plan',
      summary: 'Access ends Dec 31',
      changes: { finalJPY: { after: 0 }, features: { before: ['exports'], after: [] } },
    }),
    execute() {
      state.writes.push({ cancelled: true });
    },
  };
  const cancel = core.tool(cancellation);
  const stock = core.tool({
    enabled: true,
    kind: 'read',
    description: 'Stock',
    inputSchema: z.object({}),
    execute() {
      state.reads++;
      return { count: 12 };
    },
  });
  function estimate({ inputSchema, preview, description }) {
    return core.tool({
      enabled: true,
      kind: 'read',
      inputSchema,
      description: 'Estimate only. ' + description,
      execute(input) {
        const { revision: _, ...display } = preview(input);
        return display;
      },
    });
  }
  return { state, update, cancel, stock, quote, estimate: () => estimate(id === 'cancel' ? cancellation : booking) };
}
