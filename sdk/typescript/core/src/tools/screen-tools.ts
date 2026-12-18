import type { Step } from './controls.js';
import { z } from 'zod';
import { defineTerminalTool } from './terminal.js';
import type { ToolDefinition } from '../types/tool.js';
import { registerPresentation, replyTools } from './replies.js';
import type { ReplyTool } from './replies.js';
import { screenStep } from '../context/schema.js';

/** Names of the built-in screen proposals: choose a control, fill fields. */
export const ScreenTool = Object.freeze({
  Choose: 'choose_control',
  Fill: 'fill_form',
} as const);

const controlKinds = ['input', 'open', 'press', 'manual'] as const;
type Control = { id: number; kind: (typeof controlKinds)[number]; label?: string; filled?: boolean };
const control = z.object({
  id: z.number().int().nonnegative(),
  kind: z.enum(controlKinds),
  label: z.string().optional(),
  filled: z.boolean().optional(),
});
const controlList = z.array(control).refine(items => new Set(items.map(item => item.id)).size === items.length);
export class InvalidControls extends TypeError {}
export function screenTools(
  input: readonly Control[],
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
  const parsed = controlList.safeParse(input);
  if (!parsed.success) throw new InvalidControls('Invalid or duplicate control id');
  const controls = parsed.data;
  const step = screenStep(options);
  const { message, fields } = step.shape;
  const format = (value: Step) => (options.format ? options.format(value) : value);
  const replies = replyTools({
    ...options,
    format: reply => format(step.parse({ fields: [], action: null, ...reply })),
  });
  const actions = controls.filter(c => c.kind !== 'input').map(c => c.id);
  const inputs = controls.filter(c => c.kind === 'input').map(c => c.id);
  function allowed(ids: number[]) {
    return z
      .number()
      .int()
      .refine(id => ids.includes(id))
      .meta({ enum: ids });
  }
  type Proposal = ToolDefinition<unknown, object> & { presentation?: boolean };
  const tools: Proposal[] = [...replies.tools];
  if (actions.length) {
    tools.push({
      ...defineTerminalTool(
        ScreenTool.Choose,
        'Offer one existing control that the user can press. State what pressing it does.',
        z.strictObject({ message, action: allowed(actions) }),
        args => format({ ...args, fields: [] }),
      ),
      presentation: true,
    });
  }
  if (inputs.length) {
    const edits = z
      .array(fields.element.extend({ id: allowed(inputs) }))
      .min(1)
      .max(options.maxFields ?? 16)
      .refine(items => new Set(items.map(item => item.id)).size === items.length);
    tools.push({
      ...defineTerminalTool(
        ScreenTool.Fill,
        'Propose values only for currently visible editable controls.',
        z.strictObject({ message, fields: edits }),
        args => format({ ...args, action: null }),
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
