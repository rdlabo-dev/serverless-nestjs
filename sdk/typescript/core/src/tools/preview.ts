import { encode, record } from '../utils/json.js';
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

export type ApprovalRequirement = 'required' | 'not_required';
type Requirement<I, C> = (input: I, context: ToolContext<C>) => ApprovalRequirement | Promise<ApprovalRequirement>;
type Preview<I, C> = (input: I, context: ToolContext<C>) => ToolPreview | Promise<ToolPreview>;

/** A dynamic requirement may request approval, so it must always have a preview. */
export type ActionPolicy<I, C> =
  | { approval: 'not_required'; preview?: Preview<I, C> }
  /** Omitting approval makes the display public to chat and still requires human approval. */
  | { approval?: 'required' | Requirement<I, C>; preview: Preview<I, C> };

const encoder = new TextEncoder();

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

function validDisplay(value: Record<string, unknown>): value is Record<string, unknown> & Display {
  if (!record(value.changes)) return false;
  return (
    Object.keys(value).every(key => ['summary', 'changes', 'warnings'].includes(key)) &&
    typeof value.summary === 'string' &&
    !!value.summary.trim() &&
    Object.values(value.changes).every(change => {
      if (!record(change)) return false;
      const keys = Object.keys(change);
      return keys.length > 0 && keys.every(key => key === 'before' || key === 'after');
    }) &&
    (!('warnings' in value) || (Array.isArray(value.warnings) && value.warnings.every(w => typeof w === 'string')))
  );
}

function snapshotPreview(value: unknown) {
  // Snapshot data descriptors first. A getter or toJSON hook must never decide
  // what the user sees or change the saved record between checks.
  const json = encode(value);
  if (encoder.encode(json).length > 16 * 1024) throw new TypeError('Tool preview exceeds 16 KiB');
  const snapshot: unknown = JSON.parse(json);
  if (!record(snapshot)) throw new TypeError('Invalid tool preview');
  return snapshot;
}

export function validatePreview(value: unknown): ToolPreview {
  const snapshot = snapshotPreview(value);
  const { revision, ...display } = snapshot;
  if (typeof revision !== 'string' || !revision.trim() || !validDisplay(display))
    throw new TypeError('Invalid tool preview');
  return { revision, ...display };
}

export function validateDisplay(value: unknown): Display {
  const display = snapshotPreview(value);
  if (!validDisplay(display)) throw new TypeError('Invalid preview display');
  return display;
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
