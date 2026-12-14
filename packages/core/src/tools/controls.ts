import { z } from 'zod';
import { defineTerminalTool, type ToolDefinition } from './terminal.js';
import { registerPresentation, replyTools } from './replies.js';
import type { ReplyTool } from './replies.js';
import { screenStep } from '../context/schema.js';

/** Names of the built-in screen proposals: acknowledge, choose a control, fill fields. */
export const ScreenTool = Object.freeze({
  Acknowledge: 'acknowledge_answer',
  Choose: 'choose_control',
  Fill: 'fill_form',
} as const);

// The host presents these proposals. No model call can press a control.
export type Step = z.output<ReturnType<typeof screenStep>>;

export function screenReply(message: string, details?: Partial<Omit<Step, 'message'>>): Step {
  if (!details) return { fields: [], action: null, message };
  const { message: _previous, ...rest }: Partial<Step> = details;
  return { message, ...rest, fields: details.fields ?? [], action: details.action ?? null };
}

export function screenTools(
  controls: readonly { id: number; kind: 'input' | 'open' | 'press' | 'manual'; label?: string; filled?: boolean }[],
  options: {
    /** Character cap on reply messages. @default 1200 */
    maxLength?: number;
    /** Maximum fields a `fill_form` proposal may carry. @default 16 */
    maxFields?: number;
    format?: (step: Step) => object;
    /** Character cap per field value. @default 1500 */
    maxValueLength?: number;
    /** Override the built-in reply tools' model-facing descriptions. */
    descriptions?: Partial<Record<ReplyTool, string>>;
  } = {},
) {
  const step = screenStep(options);
  const { message, fields } = step.shape;
  const format = (value: Step) => (options.format ? options.format(value) : value);
  const replies = replyTools({
    ...options,
    format: (reply) => format(step.parse({ fields: [], action: null, ...reply })),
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
  type Proposal = ToolDefinition<unknown, object> & { presentation?: boolean };
  const tools: Proposal[] = [...replies.tools];
  if (actions.length) {
    tools.push({
      ...defineTerminalTool(
        ScreenTool.Choose,
        'Offer one existing control that the user can press. State what pressing it does.',
        z.strictObject({ message, action: allowed(actions) }),
        (args) => format({ ...args, fields: [] }),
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
        (args) => format({ ...args, action: null }),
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

/** Turn a localized table of static explanations into fixed classifier replies. */
export function localizedConstraints<L extends string>(
  rules: Record<string, { description: string } & Record<L, string>>,
  locale: L,
): Record<string, { description: string; reply: Step }> {
  return Object.fromEntries(
    Object.entries(rules).map(([name, rule]) => {
      const message = rule[locale];
      if (typeof message !== 'string' || !message.trim()) throw new TypeError('Missing localized reply: ' + name);
      return [name, { description: rule.description, reply: screenReply(message) }];
    }),
  );
}
