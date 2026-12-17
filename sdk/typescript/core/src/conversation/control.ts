import type { RunResult } from '../agent/turn.js';
import { streamResponse } from '../transport/delivery.js';
import { streamTurn, type StreamSignal } from './events.js';
import { restore, snapshot, type Conversation } from '../context/conversation.js';

// A single owner per streamed invocation. New input invalidates outstanding
// decisions without refunding work or changing grants, budgets or tool arguments.
export class Control {
  private controller = new AbortController();
  private closed = false;
  private sealed = false;
  private pending: string[] = [];
  readonly instructions: { role: 'user'; content: string }[] = [];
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
    for (const content of this.pending.splice(0)) this.instructions.push(Object.freeze({ role: 'user', content }));
    this.redirected = true;
    await this.persist?.();
  }
  begin() {
    const changed = this.redirected;
    this.redirected = false;
    return changed;
  }
  question(message: string) {
    return [message, ...this.instructions.map(m => m.content)].join('\n');
  }
  commit(state: Conversation, message: string) {
    if (!this.instructions.length) return state;
    const history = restore(state)!;
    history.messages[history.messages.length - 2] = this.question(message);
    return snapshot(history, state.recent.length, state.checkpoint);
  }
}
// The reviewer gets the question and corrections separately. Match by identity
// so identical history and tool evidence survive.
export function reviewHistory<T>(messages: T[], current: unknown, control?: Control) {
  const skip = new Set<unknown>(control?.instructions);
  if (current) skip.add(current);
  return skip.size ? messages.filter(message => !skip.has(message)) : messages;
}

export function controlled(start: (emit: (event: StreamSignal) => void, control: Control) => Promise<RunResult>) {
  const control = new Control();
  const run = streamTurn((emit) => start(emit, control).finally(control.close));
  let consumed = false;
  const events = {
    [Symbol.asyncIterator]() {
      if (consumed) throw new TypeError('Run events already consumed');
      consumed = true;
      return run.events;
    },
  };
  function toResponse(options?: { serialize: (output: unknown) => unknown }) {
    return streamResponse(async (signal, progress, delta) => {
      signal.addEventListener('abort', control.cancel, { once: true });
      for await (const event of events) {
        if (event.type === 'stage.started') await progress(event.stage);
        if (event.type === 'tool.started') await progress('tool');
      }
      const turn = await run.result;
      if (
        turn &&
        typeof turn === 'object' &&
        'finishReason' in turn &&
        turn.finishReason === 'completed' &&
        'text' in turn &&
        typeof turn.text === 'string' &&
        turn.text.length > 0
      ) {
        await delta(turn.text);
      }
      const respond: (projection?: typeof options) => Response = turn.toResponse;
      return respond(options);
    });
  }
  return { events, result: run.result, toResponse, steer: control.steer, cancel: control.cancel };
}
