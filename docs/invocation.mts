// Compile the examples against the installed packages in strict and exact-optional mode.
import { createAgent, ToolKind, tool, type Provider, type ThreadStore } from '@agent-inside/core';
import { z } from 'zod';

declare const provider: Provider;
declare const conversations: Required<ThreadStore>;
declare function requestApproval(interrupt: import('@agent-inside/core').Interrupt): Promise<boolean>;
declare function reserveStock(quantity: number, key: string, expectedVersion: string): Promise<void>;

const reserve = tool({
  kind: ToolKind.Action,
  description: 'Reserve bottles',
  inputSchema: z.object({ quantity: z.number().int().positive() }),
  approve: ({ quantity }) => ({ summary: 'Reserve ' + quantity + ' bottles?', version: 'v1' }),
  execute: async ({ quantity }, { idempotencyKey, expectedVersion }) => {
    if (!idempotencyKey || !expectedVersion) throw Error('Missing confirmation');
    await reserveStock(quantity, idempotencyKey, expectedVersion);
  },
});
const explicit = createAgent<{ inventory: number }>({
  provider,
  tools: { reserve },
  storage: { conversations },
  execution: { interrupts: true, version: 'v1' },
});
// @ts-expect-error Explicit context types must preserve the same ownership requirement.
explicit.startThread();
explicit.startThread({ scope: ['tenant', 'user'] });

export const agent = createAgent({
  provider,
  tools: { reserve },
  storage: { conversations },
  execution: { interrupts: true, version: 'v1' },
  limits: { maxSteps: 4 },
});
// @ts-expect-error Resumable manual agents need a trusted owner scope.
agent.startThread();
// @ts-expect-error An unscoped run cannot persist a confirmation.
agent.run('reserve');
const thread = agent.startThread({ scope: ['tenant', 'user'] });

const turn = await thread.run('Reserve six bottles');
if (turn.finishReason === 'interrupted') {
  const { interruptId } = turn.interrupt;
  const approved = await requestApproval(turn.interrupt);
  await thread.resume({ interruptId, approved });
  // @ts-expect-error Only the stored operation can be executed.
  await thread.resume({ interruptId, approved, args: { quantity: 12 } });
}

const result = await thread.run('List low stock', {
  limits: { maxSteps: 3, maxTokens: 2000 },
  output: z.object({ wines: z.array(z.object({ name: z.string(), remaining: z.number() })) }),
});
// @ts-expect-error Pending and failed runs have no validated output.
result.output;
if (result.finishReason === 'completed') {
  result.output.wines.map((wine) => wine.remaining.toFixed());
  // @ts-expect-error The schema does not expose cost.
  result.output.wines[0].cost;
}
// @ts-expect-error Ordinary text runs have no duplicate output.
turn.output;
// @ts-expect-error Account balances belong to budget.
await thread.run('stock', { limits: { usedTokens: 10 } });

// @ts-expect-error A checkpoint needs an actual tool boundary.
createAgent({ provider, storage: { conversations }, execution: { version: '1', checkpoints: true } });
