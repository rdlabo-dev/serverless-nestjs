import { wireValue } from '../context/outputs.js';
import type { Item } from '../loop/turn.js';
import { snapshot } from '../context/conversation.js';
import { encode, resumable } from '../tools/confirmation.js';
import { isRead, type Fact } from '../tools/reads.js';
import { signature, type ToolCall } from '../tools/arguments.js';
import type { ThreadState, StateStore } from './thread-store.js';

export interface ExecutionCheckpoint {
  attachment?: import('./artifacts.js').AttachmentRef;
  runId: string;
  version: string;
  message: string;
  expiresAt: number;
  totalTokens: number;
  calendar?: Required<import('../tools/calendar.js').CalendarOptions>;
  budgetScope?: string;
  facts: Fact[];
  replayFrom?: number;
  write?: { name: string; key: string; state: 'claimed' | 'completed' };
}

// Durable state contains only JSON evidence and receipts, never the live
// provider, service context, authentication grants or raw action results.
export function checkpointPolicy(
  catalog: readonly { name: string }[],
  names: readonly string[],
  version: string,
  ttlMs: number,
) {
  const reads = new Set(catalog.filter(isRead).map((t) => t.name));
  const writes = new Set(catalog.filter((t) => resumable.has(t)).map((t) => t.name));
  if (names.some((n) => !reads.has(n) && !writes.has(n)))
    throw new TypeError('Checkpoints require portable reads and actions');
  return { reads, writes, version, ttlMs };
}
// Named accounts belong to the same ledger wherever they were configured.
// Keep the v1 scope encoding so existing claims remain recoverable.
export function matchesCheckpoint(policy: Policy | undefined, row: ExecutionCheckpoint, current?: string): boolean {
  if (!policy || row.version !== policy.version) return false;
  const saved = row.budgetScope;
  if (saved === current) return true;
  if (!saved || !current) return false;
  const [source, monthly, scope] = JSON.parse(current);
  if (typeof scope !== 'string' || !scope.startsWith('{')) return false;
  return saved === JSON.stringify([source === 'run' ? 'agent' : 'run', monthly, scope]);
}

export type Policy = ReturnType<typeof checkpointPolicy>;
export class ExpiredAttachment extends Error {}

export class Journal {
  checkAttachments() {
    if (this.row.attachment && this.row.attachment.expiresAt <= Date.now()) throw new ExpiredAttachment();
  }
  private readonly snapshots = new Map<string, Fact>();
  readonly restored: Fact[];
  lookup(call: ToolCall) {
    return this.policy.reads.has(call.name) ? this.snapshots.get(signature(call)) : undefined;
  }
  private readonly previous: number;
  private readonly restoredWrite: ExecutionCheckpoint['write'];
  private queue = Promise.resolve();
  constructor(
    readonly policy: Policy,
    readonly row: ExecutionCheckpoint,
    private readonly persist: (row?: ExecutionCheckpoint) => Promise<void>,
  ) {
    this.restoredWrite = structuredClone(row.write);
    this.previous = row.totalTokens;
    // Keep the most recent matching snapshot in evidence order, including after a restart.
    for (const fact of structuredClone(row.facts)) {
      const id = signature(fact);
      this.snapshots.delete(id);
      this.snapshots.set(id, fact);
    }
    this.restored = [...this.snapshots.values()];
    // A correction keeps earlier evidence, but only newer reads can satisfy a replay.
    if (row.replayFrom) {
      this.snapshots.clear();
      for (const fact of row.facts.slice(row.replayFrom)) this.snapshots.set(signature(fact), fact);
    }
  }
  static open(
    policy: Policy,
    store: StateStore,
    key: string,
    state: ThreadState | undefined,
    message: string,
    runId: string,
    budgetScope: string | undefined,
    saved: () => void,
  ) {
    const row = structuredClone(
      state?.execution ?? {
        runId,
        message,
        version: policy.version,
        expiresAt: Date.now() + policy.ttlMs,
        totalTokens: 0,
        budgetScope,
        facts: [],
      },
    );
    const base = state ?? snapshot({ messages: [] }, 6);
    return new Journal(policy, row, async (execution) => {
      await store.save(key, { ...base, execution: structuredClone(execution) });
      saved();
    });
  }
  total(tokens: number) {
    return this.previous + tokens;
  }
  private save(tokens: number) {
    this.row.totalTokens = this.total(tokens);
    this.queue = this.queue.then(() => this.persist(this.row));
    return this.queue;
  }
  async redirect(message: string, tokens: number) {
    this.row.message = message;
    if (this.row.facts.length) {
      this.row.replayFrom = this.row.facts.length;
      await this.save(tokens);
    }
  }
  async read(call: ToolCall, value: unknown, tokens: number) {
    if (value === undefined || !this.policy.reads.has(call.name)) return;
    this.row.facts.push(JSON.parse(encode({ name: call.name, args: call.args, result: wireValue(value) })));
    await this.save(tokens);
  }
  async claim(name: string, tokens: number, receipt?: string) {
    if (!this.policy.writes.has(name) || this.row.write || Date.now() >= this.row.expiresAt)
      throw new Error('Invalid execution claim');
    const key = receipt ?? crypto.randomUUID();
    this.row.write = { name, key, state: 'claimed' };
    await this.save(tokens);
    return key;
  }
  async release() {
    delete this.row.write;
    await this.persist(this.row.facts.length ? this.row : undefined);
  }
  async complete(tokens: number) {
    this.row.write!.state = 'completed';
    await this.save(tokens);
  }
  // Replayed calls already carry their result. Keep each restored read once,
  // and reserve write receipts for the live prompt.
  items(current: readonly Item[], purpose: 'prompt' | 'history'): readonly Item[] {
    const facts = purpose === 'prompt' ? this.evidence() : this.restored;
    if (!facts.length) return current;
    const present = new Set<string>();
    for (const [index, item] of current.entries()) {
      const call = current[index - 1];
      if (
        item.kind === 'output' &&
        item.result !== undefined &&
        call?.kind === 'call' &&
        call.id === item.callId &&
        call.name === item.name &&
        this.policy.reads.has(call.name)
      )
        present.add(signature(call));
    }
    const restored = facts
      .filter((fact) => !present.has(signature(fact)))
      .flatMap<Item>(({ name, args, result }, i) => {
        const id = 'restored_' + i;
        return [
          { kind: 'call' as const, name, args, id, step: -i - 1 },
          { kind: 'output' as const, name, result, callId: id },
        ];
      });
    return [...restored, ...current];
  }
  evidence() {
    const write = this.restoredWrite;
    return [
      ...this.restored,
      ...(write?.state === 'completed' ? [{ name: write.name, args: {}, result: { status: 'completed' } }] : []),
    ];
  }
}
