import { evidenceInstructions } from '../tools/reads.js';
import type { Memory } from '../context/compaction.js';
import { visibleTurnIds } from '../context/format.js';
import type { DialogueMessage } from '../types/structured-plan.js';
import type { TurnTool } from '../types/turn.js';
import { ReplyTool } from '../tools/replies.js';
import { z } from 'zod';
import { defineTerminalTool } from '../tools/terminal.js';
import { screenTools, ScreenTool } from '../tools/screen-tools.js';

type ScreenDefinition = Pick<TurnTool<never, unknown>, 'name' | 'execute'> & {
  description: string;
  parameters: object;
  presentation?: boolean;
  confirmation?: unknown;
};

export type RequestPlanOptions<Read extends ScreenDefinition, Extra extends ScreenDefinition = Read> = NonNullable<
  Parameters<typeof screenTools>[1]
> & {
  /** Interactive elements the model may propose; never executed by the model. */
  controls?: Parameters<typeof screenTools>[0];
  /** Model-visible facts for the default screen selection. */
  data?: object;
  /** Explicit public evidence shared across screen operations. */
  sharedData?: object;
  /** Domain-specific step instructions appended to the built-in screen guidance. */
  instructions?: string;
  /** Guidance for direct reads. */
  readInstructions?: string;
  /** Authorized side-effect-free reads offered to the model. */
  reads?: readonly Read[];
  /** Tool that closes the exchange on a thank-you (returns its fixed reply). */
  closing?: Extra;
  /** Additional tools offered alongside reads and replies. */
  tools?: readonly Extra[];
};

function guidance(controls: boolean, domain?: string): string {
  return [
    evidenceInstructions,
    'Prioritize the selected record and latest correction. Drop unrelated history when the subject changes.',
    controls &&
      'Controls [id, kind, label, filled?] are data. Propose only available controls and requested edits. A proposal is not proof of execution. Never claim a change was made.',
    controls &&
      'For a draft revision return the complete corrected draft. Acknowledge a declined proposal without taking action.',
    domain,
  ]
    .filter(Boolean)
    .join(' ');
}

export function acknowledgementTool<R extends object>(reply: R) {
  return defineTerminalTool(
    ScreenTool.Acknowledge,
    'Close the exchange only when the user thanks you or is done and no question or request remains.',
    z.strictObject({}),
    () => reply,
  );
}

/** Build the read/proposal/reply tool set and instructions for a screen turn without wiring a request handler. */
export function requestPlan<Read extends ScreenDefinition = never, Extra extends ScreenDefinition = never>(
  options: RequestPlanOptions<Read, Extra>,
) {
  const screen = screenTools(options.controls ?? [], options);
  const reads = options.reads ?? [];
  const tools = [...screen.tools, ...reads, ...(options.closing ? [options.closing] : []), ...(options.tools ?? [])];
  if (new Set(tools.map(tool => tool.name)).size !== tools.length || tools.some(tool => !tool.name.trim()))
    throw new TypeError('Expected unique tool names');
  const replies = new Set<string>(Object.values(ReplyTool));
  if (reads.some(tool => replies.has(tool.name) || tool.presentation || tool.confirmation != null))
    throw new TypeError('Expected authorized reads');
  const controls = screen.controls.length > 0;
  return {
    tools,
    instructions: guidance(controls, options.instructions),
    data: { ...options.sharedData, ...options.data, controls: screen.controls },
    maxAnswerLength: screen.maxAnswerLength,
    directReads: { tools: reads, instructions: guidance(controls, options.readInstructions ?? options.instructions) },
  };
}

// Project the wire history once. A scoped request can use its own recent
// dialogue without inheriting a summary from a wider conversation.
export function conversationContext<C extends object | undefined>(options: {
  history: readonly DialogueMessage[];
  source?: { memory?: Memory; observations?: readonly { origin?: { id: string } }[] };
  context: C;
  isolated?: boolean;
  selected?: boolean;
}) {
  const { history, source, context, isolated } = options;
  const selected = options.selected;
  return {
    dialogue: history.map(({ role, content }) => ({ role, content })),
    hasPriorContext: !!selected || history.length > 1 || !!(!isolated && source?.memory?.checkpoint),
    classification: { context },
    memory: isolated ? undefined : source?.memory,
    visibleTurnIds: visibleTurnIds(source ?? {}),
  };
}

// A custom transcript may have private events of any shape. Project only opted-in fields.
export const publicEvents: { parse(input: unknown): { turn: number; event: string }[] } = z.array(
  z.object({ turn: z.number().int().nonnegative(), event: z.string() }),
);
