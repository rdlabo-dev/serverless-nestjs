import { streamTurn, type StreamSignal } from './events.js';
import { restore, snapshot, type Conversation } from '../context/conversation.js';

// A single owner per streamed invocation. New input invalidates outstanding
// decisions without refunding work or changing grants, budgets or tool arguments.
export class Control {
  private controller = new AbortController();
  private closed = false;
  private sealed = false;
  private pending: string[] = [];
  private applied: string[] = [];
  signal = this.controller.signal;
  bind(signal?: AbortSignal) {
    if (signal) this.signal = AbortSignal.any([this.signal, signal]);
    return this.signal;
  }
  steer = (input: string) => {
    if (typeof input !== 'string' || !input.trim()) throw new TypeError('Expected a nonempty instruction');
    if (this.closed || this.sealed || this.signal.aborted) return false;
    this.pending.push(input);
    return true;
  };
  cancel = () => {
    if (this.closed || this.signal.aborted) return false;
    this.controller.abort();
    return true;
  };
  close = () => {
    this.closed = true;
  };
  seal() {
    this.sealed = true;
  }
  get stale() {
    return this.pending.length > 0;
  }
  persist?: () => Promise<void>;
  redirected = false;
  async apply() {
    this.applied.push(...this.pending.splice(0));
    this.redirected = true;
    await this.persist?.();
  }
  begin() {
    const changed = this.redirected;
    this.redirected = false;
    return changed;
  }
  get instructions() {
    return this.applied.map((content) => ({ role: 'user' as const, content }));
  }
  question(message: string) {
    return [message, ...this.applied].join('\n');
  }
  commit(state: Conversation, message: string) {
    if (!this.applied.length) return state;
    const history = restore(state)!;
    history.messages[history.messages.length - 2] = this.question(message);
    return snapshot(history, state.recent.length, state.checkpoint);
  }
}
export function controlled<T>(start: (emit: (event: StreamSignal) => void, control: Control) => Promise<T>) {
  const control = new Control();
  const run = streamTurn<T>((emit) => start(emit, control).finally(control.close));
  return { ...run, steer: control.steer, cancel: control.cancel };
}
