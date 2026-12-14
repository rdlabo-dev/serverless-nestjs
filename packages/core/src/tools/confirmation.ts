import type { Interrupt } from '../transport/wire.js';
export type { Interrupt } from '../transport/wire.js';
import type { ToolContext } from './terminal.js';

/** A server-projected description and a version identifying the operation and resource state. */
export interface Confirmation {
  readonly summary: string;
  readonly version: string;
}
export interface InterruptDecision {
  readonly interruptId: string;
  readonly approved: boolean;
}
export const writeBoundary = new WeakMap<
  object,
  { expiresAt: number; release(): Promise<void>; claim(key?: string): Promise<string>; complete(): Promise<void> }
>();
/** Enable at least one durable capability with a shared version and lifetime. */
export type ExecutionConfig = (
  | { readonly checkpoints: true; readonly interrupts?: boolean }
  | { readonly interrupts: true; readonly checkpoints?: boolean }
) & {
  /** Change on incompatible handler or schema updates. */
  readonly version: string;
  readonly ttlMs?: number;
};

export interface Pending extends Interrupt {
  name: string;
  version: string;
  resourceVersion: string;
  input: string;
  args: string;
}

export function confirm(value: Confirmation): Confirmation {
  if (
    typeof value.summary !== 'string' ||
    !value.summary.trim() ||
    typeof value.version !== 'string' ||
    !value.version.trim()
  )
    throw new TypeError('Expected a confirmation summary and version');
  return { summary: value.summary, version: value.version };
}

// Only JSON values round-trip exactly through the durable command record.
export function encode(value: unknown): string {
  return JSON.stringify(value, function (key, part) {
    const original = this[key];
    if (
      (typeof part === 'number' && (!Number.isFinite(part) || Object.is(part, -0))) ||
      !['string', 'boolean', 'number', 'object'].includes(typeof part) ||
      original !== part ||
      (part !== null &&
        typeof part === 'object' &&
        !Array.isArray(part) &&
        Object.getPrototypeOf(part) !== Object.prototype &&
        Object.getPrototypeOf(part) !== null)
    )
      throw new TypeError('A resumable command requires plain JSON arguments');
    return part;
  });
}

export class Pause extends Error {
  constructor(
    readonly nameOfTool: string,
    readonly input: string,
    readonly args: string,
    readonly confirmation: Confirmation,
  ) {
    super('Awaiting confirmation');
  }
}

type Resolution = 'completed' | 'not_executed' | 'unknown';
export type Reconcile<C> = (request: {
  idempotencyKey: string;
  context: C;
  abortSignal?: AbortSignal;
}) => Resolution | Promise<Resolution>;
export const reconcilers = new WeakMap<object, Reconcile<unknown>>();
export const resumable = new WeakMap<
  object,
  (command: Pending, context: ToolContext<unknown>, claim: () => Promise<void>) => Promise<boolean>
>();
