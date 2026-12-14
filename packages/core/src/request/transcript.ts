import type { RuntimeTurn } from './options.js';
import { agentError } from '../transport/errors.js';
import type { DialogueMessage } from '../agent/structured-plan.js';

export type ConversationInput = { latest: string; history: readonly DialogueMessage[] };

type Awaitable<T> = T | Promise<T>;

/** A transcript owns both fields, so inference cannot use a different message than the one the host approved. */
export type RequestSource<I, Q extends ConversationInput, Turn> =
  | {
      transcript?: never;
      prepare: (input: I) => Awaitable<Response | (Turn & { message: string })>;
    }
  | {
      transcript: { read: (input: NoInfer<I>) => Q };
      prepare: (input: I, question: Q) => Awaitable<Response | (Turn & { message?: never; history?: never })>;
    };

export type PreparedTurn = {
  request: RuntimeTurn & { message?: string };
  dialogue?: { message: string; history: readonly DialogueMessage[] };
};

export function bindSource(
  options: RequestSource<object, ConversationInput, RuntimeTurn>,
): (input: object) => Promise<Response | PreparedTurn> {
  if (options.transcript === undefined) {
    const prepare = options.prepare.bind(options);
    return async (input) => {
      const request = await prepare(input);
      return request instanceof Response ? request : { request };
    };
  }
  if (typeof options.transcript?.read !== 'function') throw new TypeError('Supply a transcript reader');
  const read = options.transcript.read.bind(options.transcript);
  const prepare = options.prepare.bind(options);
  return async (input) => {
    const question = read(input);
    const { latest, history } = question;
    if (typeof latest !== 'string' || !latest.trim()) return agentError('invalid_request');
    const request = await prepare(input, question);
    if (request instanceof Response) return request;
    if ('message' in request || 'history' in request)
      throw new TypeError('The transcript supplies message and history');
    return { request, dialogue: { message: latest, history } };
  };
}
