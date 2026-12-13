import { createAuth, type Principal } from '@agent-inside/auth';
import {
  createAgent,
  definePermissions,
  ToolKind,
  type AuthenticatedAgentOptions,
  type Provider,
  type ToolContext,
} from '@agent-inside/core';
import { z } from 'zod';

declare const provider: Provider;
const permissions = definePermissions({ Read: 'inventory.read' });
export const tools = {
  inventory: permissions.tool({
    kind: ToolKind.Read,
    description: 'Look up stock',
    permissions: ['inventory.read'],
    inputSchema: z.object({ sku: z.string() }),
    execute: ({ sku }, { context }: ToolContext<{ count(sku: string): number }>) => context.count(sku),
  }),
};
export const auth = createAuth({
  permissions,
  authorize: async () => ({
    permissions: ['inventory.read'],
    accessVersion: '1',
    context: { count: (_sku: string) => 12 },
  }),
});
export const options = {
  provider,
  tools,
  auth,
  onEvent(event) {
    if (event.type === 'tool.completed') {
      event.durationMs.toFixed();
      event.name.toUpperCase();
      // @ts-expect-error Events contain no tool arguments.
      event.args;
    }
    if (event.type === 'turn.completed') {
      event.totalTokens.toFixed();
      // @ts-expect-error Only the trusted result stream includes the Turn.
      event.turn;
    }
    // @ts-expect-error Observers cannot change events.
    event.runId = 'changed';
  },
} satisfies AuthenticatedAgentOptions<typeof tools, Principal>;
export const agent = createAgent(options);
declare const principal: Principal;
const turn = await agent.run('stock?', { principal });
turn.text.toUpperCase();
turn.usage.totalTokens.toFixed();
// @ts-expect-error A caller cannot replace the authenticated services.
agent.run('stock?', { principal, context: {} });
// @ts-expect-error Protected operations need an authorizer.
createAgent({ provider, tools });
// @ts-expect-error There is only one text field.
turn.output;

import { createAgentClient } from '@agent-inside/core/client';
const endpoint = '/screen';
const replySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('stock'), count: z.number() }),
  z.object({ kind: z.literal('ask'), question: z.string() }),
]);
export const screenClient = createAgentClient({ endpoint, replySchema });
const screen = await screenClient.send('stock?');
// @ts-expect-error A Date cannot represent a top-level JSON object.
createAgentClient({ endpoint, replySchema: z.object({}).transform(() => new Date()) });
if (screen.kind === 'stock') screen.count.toFixed();
else screen.question.toUpperCase();
interface Quote {
  message: string;
}
declare const quote: { parse(input: unknown): Quote };
const answer = await createAgentClient({ endpoint, replySchema: quote }).send('quote?');
answer.message.toUpperCase();
// @ts-expect-error A union branch cannot own metering fields.
createAgentClient({ endpoint, replySchema: z.union([replySchema, z.object({ usage: z.string() })]) });
// @ts-expect-error Replies must be JSON objects.
createAgentClient({ endpoint, replySchema: z.array(z.string()) });

const typed = agent.runStreamed('count', {
  principal,
  limits: { maxSteps: 2 },
  output: z.object({ total: z.number() }),
});
const checked = await typed.result;
if (checked.finishReason === 'completed') {
  checked.output.total.toFixed();
  // @ts-expect-error No field that was not declared by the schema.
  checked.output.count;
}
for await (const event of typed.events) {
  if (event.type === 'turn.completed' && event.turn.finishReason === 'completed') event.turn.output.total.toFixed();
}
// @ts-expect-error Model output must be a schema.
agent.run('count', { principal, output: { total: 1 } });
// @ts-expect-error Interrupts require a locking store.
createAgent({ provider, execution: { interrupts: true, version: '1' } });

import type { ExecutionConfig } from '@agent-inside/core';
const readRecovery: ExecutionConfig = { version: '1', checkpoints: true };
// @ts-expect-error No capability enabled
const inactive: ExecutionConfig = { version: '1', checkpoints: false };
// @ts-expect-error Invalid flag
const invalid: ExecutionConfig = { version: '1', interrupts: true, checkpoints: 'yes' };
void [readRecovery, inactive, invalid];

import { openTranscript } from '@agent-inside/core/context';
// @ts-expect-error A projected transcript has no bound model.
openTranscript([], { project: () => '', compaction: { countTokens: () => 1 } });
