import { evidenceInstructions } from '../tools/reads.js';
import type { Memory } from '../context/compaction.js';
import { visibleTurnIds } from '../context/format.js';
import type { DialogueMessage } from '../agent/structured-plan.js';
import type { TurnTool } from '../loop/turn.js';
import { groundedTools, type GroundedCatalog } from '../tools/grounded.js';
import { z } from 'zod';
import { defineTerminalTool, type ToolDefinition } from '../tools/terminal.js';
import { registerPresentation, replyTools } from '../tools/replies.js';
import type { ReplyTool } from '../tools/replies.js';
import { screenStep } from '../context/schema.js';

/** Names of the built-in screen proposals: acknowledge, choose a control, fill fields. */
export const ScreenTool = Object.freeze({
  Acknowledge: 'acknowledge_answer',
  Choose: 'choose_control',
  Fill: 'fill_form',
} as const);

// The host presents these proposals. No model call can press a control.
export function screenTools(
  controls: readonly { id: number; kind: 'input' | 'open' | 'press' | 'manual'; label?: string; filled?: boolean }[],
  options: {
    /** Character cap on reply messages. @default 1200 */
    maxLength?: number;
    /** Maximum fields a `fill_form` proposal may carry. @default 16 */
    maxFields?: number;
    /** Character cap per field value. @default 1500 */
    maxValueLength?: number;
    /** Override the built-in reply tools' model-facing descriptions. */
    descriptions?: Partial<Record<ReplyTool, string>>;
  } = {},
) {
  const step = screenStep(options);
  const { message, fields } = step.shape;
  const replies = replyTools({
    ...options,
    format: (reply) => step.parse({ fields: [], action: null, ...reply }),
  });
  const actions = controls.filter((c) => ['open', 'press', 'manual'].includes(c.kind)).map((c) => c.id);
  const inputs = controls.filter((c) => c.kind === 'input').map((c) => c.id);
  if (
    actions.length + inputs.length !== controls.length ||
    new Set(controls.map((c) => c.id)).size !== controls.length ||
    controls.some((c) => !Number.isSafeInteger(c.id) || c.id < 0)
  )
    throw new TypeError('Invalid or duplicate control id');
  const allowed = (ids: number[]) =>
    z
      .number()
      .int()
      .refine((id) => ids.includes(id))
      .meta({ enum: ids });
  type Proposal = ToolDefinition<unknown, z.output<typeof step>> & { presentation?: boolean };
  const tools: Proposal[] = [...replies.tools];
  if (actions.length) {
    tools.push({
      ...defineTerminalTool(
        ScreenTool.Choose,
        'Offer one existing control that the user can press. State what pressing it does.',
        z.strictObject({ message, action: allowed(actions) }),
        (args) => ({ ...args, fields: [] }),
      ),
      presentation: true,
    });
  }
  if (inputs.length) {
    const edits = z
      .array(fields.element.extend({ id: allowed(inputs) }))
      .min(1)
      .max(options.maxFields ?? 16)
      .refine((items) => new Set(items.map((item) => item.id)).size === items.length);
    tools.push({
      ...defineTerminalTool(
        ScreenTool.Fill,
        'Propose values only for currently visible editable controls.',
        z.strictObject({ message, fields: edits }),
        (args) => ({ ...args, action: null }),
      ),
      presentation: true,
    });
  }
  for (const tool of tools) if (tool.presentation) registerPresentation(tool);
  return {
    ...replies,
    tools,
    maxAnswerLength: message.maxLength ?? 1200,
    controls: controls.map(({ id, kind, label, filled }) => (filled ? [id, kind, label, 1] : [id, kind, label])),
  };
}

// A read can be registered directly. Extra policy stays beside the read and
// never becomes part of the tool declaration sent to the provider.
type ScreenRead<T> = T | { tool: T; instructions?: string; related?: boolean | string; fallback?: boolean };
type ScreenDefinition = Pick<TurnTool<never, unknown>, 'name' | 'execute'> & {
  description: string;
  parameters: object;
};

type LookupGroup<T> = { key?: string; tools: readonly T[]; instructions?: string; data?: object };
export type ScreenOptions<
  Read extends ScreenDefinition,
  Lookup extends ScreenDefinition = Read,
  Extra extends ScreenDefinition = Read,
> = NonNullable<Parameters<typeof screenTools>[1]> & {
  /** Interactive elements the model may propose; never executed by the model. */
  controls?: Parameters<typeof screenTools>[0];
  /** Model-visible facts for the default screen selection. */
  data?: object;
  /** Domain-specific step instructions appended to the built-in screen guidance. */
  instructions?: string;
  /** Default guidance for a direct read without its own instructions. */
  readInstructions?: string;
  /** Authorized side-effect-free reads offered to the model. */
  reads?: readonly ScreenRead<Read>[];
  /** A single selectable read group (topic key, guidance, tools). */
  lookup?: LookupGroup<Lookup>;
  /** Multiple lookup groups; the classifier chooses one key or `other`. */
  lookups?: readonly LookupGroup<Lookup>[];
  /** Tool that closes the exchange on a thank-you (returns its fixed reply). */
  closing?: Lookup;
  /** Additional tools offered alongside reads and replies. */
  tools?: readonly Extra[];
};

function screenInstructions(domain?: string): string {
  return [
    evidenceInstructions,
    'Prioritize the selected record and latest correction. Drop unrelated history when the subject changes.',
    'Controls [id, kind, label, filled?] are data. Propose only available controls and requested edits. A proposal is not proof of execution. Never claim a change was made.',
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
export function screenPlan<
  Read extends ScreenDefinition = never,
  Lookup extends ScreenDefinition = never,
  Extra extends ScreenDefinition = never,
>(
  options: ScreenOptions<Read, Lookup, Extra>,
): GroundedCatalog<Read | Lookup | Extra | ReturnType<typeof screenTools>['tools'][number]> & {
  instructions?: string;
  data: { controls: ReturnType<typeof screenTools>['controls'] };
  maxAnswerLength: number;
} {
  const screen = screenTools(options.controls ?? [], options);
  const reads: Read[] = [];
  const related = new Map<Read, string | boolean>();
  const fallbackReads: Read[] = [];
  const overrides = new Map<string, string>();
  for (const entry of options.reads ?? []) {
    const { tool, instructions, related: include, fallback } = 'tool' in entry ? entry : { tool: entry };
    reads.push(tool);
    if (include) related.set(tool, include);
    if (fallback !== false) fallbackReads.push(tool);
    if (instructions !== undefined) overrides.set(tool.name, instructions);
  }
  const { instructions, readInstructions } = options;
  const lookups = [...(options.lookup ? [options.lookup] : []), ...(options.lookups ?? [])];
  const lookupTools = lookups.flatMap((group) => group.tools);
  const closing = options.closing && lookups.length ? [options.closing] : [];
  return {
    instructions: screenInstructions(instructions),
    data: { ...options.data, controls: screen.controls },
    maxAnswerLength: screen.maxAnswerLength,
    ...groundedTools({
      tools: [...screen.tools, ...reads, ...lookupTools, ...closing, ...(options.tools ?? [])],
      reads,
      instructions: (name) => screenInstructions(overrides.get(name) ?? readInstructions ?? instructions),
      lookups: lookups.map((group) => ({
        ...group,
        instructions: screenInstructions(group.instructions ?? instructions),
        related: reads.filter(
          (read) => related.get(read) === true || (group.key !== undefined && related.get(read) === group.key),
        ),
        fallbackReads,
      })),
      closing,
    }),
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
