import writePolicy from './write-policy.js';
import { encode } from '../json.js';
export { encode } from '../json.js';
import { canonicalJson } from './arguments.js';
import type { Interrupt } from '../transport/wire.js';
export type { Interrupt } from '../transport/wire.js';
import type { ToolContext } from './terminal.js';

import type { ToolPreview } from './preview.js';

export class RenewApproval extends Error {
  constructor(readonly preview: ToolPreview) {
    super('Approval target changed');
  }
}

export interface InterruptDecision {
  readonly interruptId: string;
  readonly approved: boolean;
}
export const delegatedProposals = new WeakSet<object>();
export const delegatedActions = new WeakSet<object>();
export const writeBoundary = new WeakMap<
  object,
  {
    expiresAt: number;
    release(): Promise<void>;
    claim(key?: string): Promise<string>;
    complete(): Promise<void>;
  }
>();
/** Enable at least one durable capability with a shared version and lifetime. */
export type ExecutionConfig = (
  | { readonly checkpoints: true; readonly interrupts?: boolean }
  | { readonly interrupts: true; readonly checkpoints?: boolean }
) & {
  /** Change on incompatible handler or schema updates. */
  readonly version: string;
  readonly ttlMs?: number;
  /** Require a valid preview and human confirmation for every action. */
  readonly requireApproval?: boolean;
  /** Optional host model review. Continuing never satisfies human approval. */
  readonly reviewPreview?: (display: Omit<ToolPreview, 'revision'>) => Promise<'continue' | 'stop'>;
};

export interface Pending extends Interrupt {
  delegated?: true;
  name: string;
  version: string;
  budgetScope?: string;
  tokenScope?: string;
  previewVersion?: 1;
  resourceVersion: string;
  input: string;
  args: string;
}

// Validate before normalizing. Storage keeps the original key order for v1 readers.
export function approvalKey(value: unknown) {
  return canonicalJson(JSON.parse(encode(value)));
}

export class Pause extends Error {
  constructor(
    readonly nameOfTool: string,
    readonly input: string,
    readonly args: string,
    readonly confirmation: ToolPreview,
  ) {
    super('Awaiting confirmation');
  }
}

type Resolution = keyof typeof writePolicy.reconcile;
export function resolveWrite(status: Resolution) {
  return typeof status === 'string' && Object.hasOwn(writePolicy.reconcile, status)
    ? writePolicy.reconcile[status]
    : 'conflict';
}
export type Reconcile<C> = (request: {
  idempotencyKey: string;
  context: C;
  abortSignal?: AbortSignal;
}) => Resolution | Promise<Resolution>;
export const reconcilers = new WeakMap<object, Reconcile<unknown>>();
export const resumable = new WeakMap<
  object,
  (
    command: Pending & { preview: ToolPreview },
    context: ToolContext<unknown>,
    claim: () => Promise<void>,
    start: () => void,
    matches: (saved: ToolPreview, current: ToolPreview) => boolean,
  ) => Promise<string | false>
>();
