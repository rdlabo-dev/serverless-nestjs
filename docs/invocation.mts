// Compile the examples against the installed packages in strict and exact-optional mode.
import { createAgent, ToolKind, tool, type Provider, type ToolContext, type ThreadStore } from '@agent-inside/core';
import { z } from 'zod';

declare const provider: Provider;
declare const conversations: Required<ThreadStore>;
declare function requestApproval(interrupt: import('@agent-inside/core').Interrupt): Promise<boolean>;
declare function reserveStock(quantity: number, key: string, expectedVersion: string): Promise<void>;

const reserve = tool({
  kind: ToolKind.Action,
  description: 'Reserve bottles',
  inputSchema: z.object({ quantity: z.number().int().positive() }),
  approval: 'required',
  preview: ({ quantity }, { context }: ToolContext<{ inventory: number; revision: string }>) => {
    if (quantity > context.inventory) throw new Error('Insufficient stock');
    return {
      revision: context.revision,
      summary: 'Reserve ' + quantity + ' bottles?',
      changes: { inventory: { before: context.inventory, after: context.inventory - quantity } },
    };
  },
  execute: async ({ quantity }, { idempotencyKey, expectedVersion }) => {
    if (!idempotencyKey || !expectedVersion) throw Error('Missing confirmation');
    await reserveStock(quantity, idempotencyKey, expectedVersion);
  },
});
export const agent = createAgent({
  limits: { maxSteps: 4 },
  provider,
  tools: { reserve },
  storage: { conversations },
  execution: { interrupts: true, version: 'v1' },
});
// @ts-expect-error Durable execution requires a trusted owner.
agent.startThread();
const owner = { scope: ['tenant', 'user'] as const };
const context = { inventory: 12, revision: 'v1' };
const thread = agent.startThread(owner);
const decision = { interruptId: 'i', approved: true };
thread.resume(decision, { context });
thread.run('stock', { context, output: z.object({ total: z.number() }) });
// @ts-expect-error No recovery in approval-only mode.
thread.recover('r', { context });
const common = { provider, tools: { reserve }, storage: { conversations } };
const recovery = createAgent({ ...common, execution: { checkpoints: true, version: '1' } }).startThread(
  owner,
);
recovery.recover('r', { context });
recovery.discard('r');
// @ts-expect-error No approvals in checkpoint-only mode.
recovery.resume(decision, { context });
const both = createAgent({
  ...common,
  execution: { interrupts: true, checkpoints: true, version: '1' },
}).startThread(owner);
both.resume(decision, { context });
both.recover('r', { context });
// @ts-expect-error Text only while checkpointing.
both.runStreamed('stock', { context, output: z.string() });

// @ts-expect-error An unscoped run cannot persist a confirmation.
agent.run('reserve');
// @ts-expect-error The tool requires inventory context.
thread.run('reserve');

const turn = await thread.run('Reserve six bottles', { context });
if (turn.finishReason === 'interrupted') {
  const { interruptId } = turn.interrupt;
  const approved = await requestApproval(turn.interrupt);
  await thread.resume({ interruptId, approved }, { context });
  // @ts-expect-error Only the stored operation can be executed.
  await thread.resume({ interruptId, approved, args: { quantity: 12 } }, { context });
}

const result = await thread.run('List low stock', {
  context,
  limits: { maxSteps: 3, maxTokens: 2000 },
  output: z.object({ wines: z.array(z.object({ name: z.string(), remaining: z.number() })) }),
});
// @ts-expect-error Pending and failed runs have no validated output.
result.output;
if (result.finishReason === 'completed') {
  // @ts-expect-error Structured success requires an explicit public projection.
  result.toResponse();
  result.toResponse({ serialize: ({ wines }) => ({ count: wines.length }) });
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

const textOptions: import('@agent-inside/core').RunOptions = { limits: { maxSteps: 2 } };
const threadOptions: import('@agent-inside/core').ThreadRunOptions = { limits: { maxSteps: 2 } };
createAgent({ provider }).run('stock', textOptions);
createAgent({ provider }).startThread().run('stock', threadOptions);
declare const ambiguous: { output?: z.ZodType };
// @ts-expect-error A possible schema cannot select the plain-text response.
createAgent({ provider }).run('stock', ambiguous);
// @ts-expect-error Streamed results require the same output contract.
createAgent({ provider }).runStreamed('stock', ambiguous);
