import { evidenceInstructions } from '../tools/reads.js';

import type { DialogueMessage } from '../types/structured-plan.js';
import type { TurnTool } from '../types/turn.js';
import { ReplyTool } from '../tools/replies.js';
export { InvalidControls } from '../tools/screen-tools.js';
import { screenTools } from '../tools/screen-tools.js';

type ScreenDefinition = Pick<TurnTool<never, unknown>, 'name' | 'execute'> & {
  description: string;
  parameters: object;
  presentation?: boolean;
  confirmation?: unknown;
};

export type RequestPlanOptions<Read extends ScreenDefinition> = NonNullable<Parameters<typeof screenTools>[1]> & {
  /** Interactive elements the model may propose; never executed by the model. */
  controls?: Parameters<typeof screenTools>[0];
  /** Model-visible facts for the default screen selection. */
  data?: object;
  /** Domain-specific step instructions appended to the built-in screen guidance. */
  instructions?: string;
  /** Authorized side-effect-free reads offered to the model. */
  reads?: readonly Read[];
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

/** Build the read/proposal/reply tool set and instructions for a screen turn without wiring a request handler. */
export function requestPlan<Read extends ScreenDefinition = never>(options: RequestPlanOptions<Read>) {
  const screen = screenTools(options.controls === undefined ? [] : options.controls, options);
  const reads = options.reads ?? [];
  const tools = [...screen.tools, ...reads];
  if (new Set(tools.map(tool => tool.name)).size !== tools.length || tools.some(tool => !tool.name.trim()))
    throw new TypeError('Expected unique tool names');
  const replies = new Set<string>(Object.values(ReplyTool));
  if (reads.some(tool => replies.has(tool.name) || tool.presentation || tool.confirmation != null))
    throw new TypeError('Expected authorized reads');
  const controls = screen.controls.length > 0;
  return {
    tools,
    instructions: guidance(controls, options.instructions),
    data: { ...options.data, controls: screen.controls },
    maxAnswerLength: screen.maxAnswerLength,
    directReads: { tools: reads },
  };
}

// Screens see only the dialogue provided by the host, never a broader client checkpoint.
export function conversationContext({
  history,
  data,
}: {
  history: readonly DialogueMessage[];

  data?: object;
}) {
  return {
    dialogue: history.map(({ role, content }) => ({ role, content })),
    hasPriorContext: history.length > 1 || !!(data && Object.keys(data).length),
  };
}
