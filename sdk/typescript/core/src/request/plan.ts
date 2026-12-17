import type { ReadInstructions } from '../tools/scoped-reads.js';
import { evidenceInstructions } from '../tools/reads.js';
import type { Memory } from '../context/compaction.js';
import { visibleTurnIds } from '../context/format.js';
import type { DialogueMessage } from '../agent/structured-plan.js';
import type { TurnTool } from '../loop/turn.js';
import { groundedTools, type GroundedCatalog } from '../tools/grounded.js';
import { z } from 'zod';
import { defineTerminalTool } from '../tools/terminal.js';
import { screenTools, ScreenTool } from '../tools/screen-tools.js';

// A read can be registered directly. Extra policy stays beside the read and
// never becomes part of the tool declaration sent to the provider.
type ScreenRead<T> = T | { tool: T; instructions?: ReadInstructions; related?: boolean | string; fallback?: boolean };
type ScreenDefinition = Pick<TurnTool<never, unknown>, 'name' | 'execute'> & {
  description: string;
  parameters: object;
};

type LookupGroup<T> = { key?: string; tools: readonly T[]; instructions?: string; data?: object };
export type RequestPlanOptions<
  Read extends ScreenDefinition,
  Lookup extends ScreenDefinition = Read,
  Extra extends ScreenDefinition = Read,
> = NonNullable<Parameters<typeof screenTools>[1]> & {
  /** Interactive elements the model may propose; never executed by the model. */
  controls?: Parameters<typeof screenTools>[0];
  /** Model-visible facts for the default screen selection. */
  data?: object;
  /** Explicit public evidence for general inference and every scoped lookup. */
  sharedData?: object;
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
export function requestPlan<
  Read extends ScreenDefinition = never,
  Lookup extends ScreenDefinition = never,
  Extra extends ScreenDefinition = never,
>(
  options: RequestPlanOptions<Read, Lookup, Extra>,
): GroundedCatalog<Read | Lookup | Extra | ReturnType<typeof screenTools>['tools'][number]> & {
  instructions?: string;
  data: { controls: ReturnType<typeof screenTools>['controls'] };
  maxAnswerLength: number;
} {
  const screen = screenTools(options.controls ?? [], options);
  const instructionsForRead = (domain?: string) => guidance(screen.controls.length > 0, domain);
  const reads: Read[] = [];
  const related = new Map<Read, string | boolean>();
  const fallbackReads: Read[] = [];
  const direct = options.readInstructions ?? options.instructions;
  const guidanceByName = new Map<string, string>();
  for (const entry of options.reads ?? []) {
    const { tool, instructions, related: include, fallback } = 'tool' in entry ? entry : { tool: entry };
    reads.push(tool);
    if (include) related.set(tool, include);
    if (fallback !== false) fallbackReads.push(tool);
    if (instructions !== undefined)
      guidanceByName.set(
        tool.name,
        typeof instructions === 'string' ? instructions : [direct, instructions.append].filter(Boolean).join(' '),
      );
  }
  const { instructions } = options;
  const lookups = [...(options.lookup ? [options.lookup] : []), ...(options.lookups ?? [])];
  const lookupTools = lookups.flatMap((group) => group.tools);
  const closing = options.closing && lookups.length ? [options.closing] : [];
  return {
    instructions: instructionsForRead(instructions),
    data: { ...options.sharedData, ...options.data, controls: screen.controls },
    maxAnswerLength: screen.maxAnswerLength,
    ...groundedTools({
      tools: [...screen.tools, ...reads, ...lookupTools, ...closing, ...(options.tools ?? [])],
      reads,
      instructions: (name) => instructionsForRead(guidanceByName.get(name) ?? direct),
      lookups: lookups.map((group) => ({
        ...group,
        ...(group.data && options.sharedData && { data: { ...options.sharedData, ...group.data } }),
        instructions: instructionsForRead(group.instructions ?? instructions),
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

// A custom transcript may have private events of any shape. Project only opted-in fields.
export const publicEvents: { parse(input: unknown): { turn: number; event: string }[] } = z.array(z.object({ turn: z.number().int().nonnegative(), event: z.string() }));
