import type { Pending } from '../types/approval.js';
import { encode, canonicalJson } from '../utils/json.js';
import writePolicy from './write-policy.js';
import type { ToolContext } from '../types/tool.js';
import type { ToolPreview } from './preview.js';

export class RenewApproval extends Error {
  constructor(readonly preview: ToolPreview) {
    super('Approval target changed');
  }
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
