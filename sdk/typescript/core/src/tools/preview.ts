import { policy } from '../wasm.js';
import { encode } from '../utils/json.js';
import { available, type Availability } from './contract.js';
import type { ToolContext } from '../types/tool.js';

type JsonValue = string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue };
type Change =
  | { readonly before: JsonValue; readonly after?: JsonValue }
  | { readonly before?: JsonValue; readonly after: JsonValue };

/** A read-only account of the effects the host can commit at this revision. */
export interface ToolPreview {
  readonly revision: string;
  readonly summary: string;
  readonly changes: Readonly<Record<string, Change>>;
  readonly warnings?: readonly string[];
}

/** Whether the host must obtain confirmation before executing this action. */
type ApprovalRequirement = 'required' | 'not_required';
type Requirement<I, C> = (input: I, context: ToolContext<C>) => ApprovalRequirement | Promise<ApprovalRequirement>;
type Preview<I, C> = (input: I, context: ToolContext<C>) => ToolPreview | Promise<ToolPreview>;

/** A dynamic requirement may request approval, so it must always have a preview. */
export type ActionPolicy<I, C> =
  | { approval: 'not_required'; preview?: Preview<I, C> }
  /** Omitting approval makes the display public to chat and still requires human approval. */
  | { approval?: 'required' | Requirement<I, C>; preview: Preview<I, C> };

type Display = Omit<ToolPreview, 'revision'>;
export type PreviewReview = (display: Display) => Promise<'continue' | 'stop'>;

// The validated snapshot is already JSON. Only protocol bindings need its schema.
export function displaySchema() {
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    required: ['summary', 'changes'],
    additionalProperties: false,
    properties: {
      summary: { type: 'string' },
      changes: {
        type: 'object',
        propertyNames: { type: 'string' },
        additionalProperties: {
          anyOf: [
            {
              type: 'object',
              properties: { before: {}, after: {} },
              required: ['before'],
              additionalProperties: false,
            },
            { type: 'object', properties: { after: {} }, required: ['after'], additionalProperties: false },
          ],
        },
      },
      warnings: { type: 'array', items: { type: 'string' } },
    },
  };
}

function snapshotPreview(value: unknown, withRevision: boolean) {
  // Only inspect data descriptors. Never execute getters or toJSON during approval.
  const json = encode(value);
  if (!policy(json).valid_preview(withRevision))
    throw new TypeError(withRevision ? 'Invalid tool preview' : 'Invalid preview display');
  return JSON.parse(json);
}

export function validatePreview(value: unknown): ToolPreview {
  return snapshotPreview(value, true);
}

export function validateDisplay(value: unknown): Display {
  return snapshotPreview(value, false);
}

export async function reviewDisplay(preview: ToolPreview, review?: PreviewReview) {
  if (!review) return true;
  const { revision: _, ...display } = preview;
  return (await review(structuredClone(display))) === 'continue';
}

export function actionInput<T>(value: T): T {
  return JSON.parse(encode(value));
}

export async function inspectAction<I, C>(
  options: ActionPolicy<I, C> & { enabled?: Availability<C> },
  args: I,
  request: ToolContext<C>,
) {
  if (!available(options.enabled, request.context)) throw new Error('Tool disabled');
  const requirement =
    typeof options.approval === 'function'
      ? await options.approval(structuredClone(args), { ...request })
      : options.approval;
  request.abortSignal?.throwIfAborted();
  if (requirement !== 'required' && requirement !== 'not_required') throw new TypeError('Invalid approval requirement');
  const preview = options.preview && validatePreview(await options.preview(structuredClone(args), { ...request }));
  request.abortSignal?.throwIfAborted();
  return { requirement, preview };
}
