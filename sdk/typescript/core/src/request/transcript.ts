import { DuplicateObservationError } from '../context/history.js';
import { z } from 'zod';
import type { RuntimeTurn } from './options.js';
import { agentError } from '../transport/errors.js';
import type { DialogueMessage } from '../agent/structured-plan.js';
import { immediate, type ImmediateReply } from './immediate.js';

export type ConversationInput = {
  latest: string;
  history: readonly DialogueMessage[];
};

// A custom transcript may have private events of any shape. Project only opted-in fields.
const publicEvents = z.array(z.object({ turn: z.number().int().nonnegative(), event: z.string() }));

type Awaitable<T> = T | Promise<T>;

/** A transcript owns both fields, so inference cannot use a different message than the one the host approved. */
export type RequestSource<I, Q extends ConversationInput, Turn extends { context: object | null }, Reply extends object> =
  | {
      transcript?: never;
      prepare: (input: I, context: NoInfer<Turn['context']>) =>
        Awaitable<Response | ImmediateReply<Reply> | (Turn & { message: string })>;
    }
  | {
      transcript: { shareEvents?: boolean; read: (input: NoInfer<I>) => Q };
      prepare: (input: I, question: Q, context: NoInfer<Turn['context']>) =>
        Awaitable<Response | ImmediateReply<Reply> | (Turn & { message?: never; history?: never })>;
    };

export type PreparedTurn = {
  request: RuntimeTurn & { message?: string };
  dialogue?: { screenEvents?: z.output<typeof publicEvents>; message: string; history: readonly DialogueMessage[] };
};

export function bindSource(
  options: RequestSource<object, ConversationInput, RuntimeTurn, object>,
): (input: object, context: object | null) => Promise<Response | ImmediateReply<object> | PreparedTurn> {
  if (options.transcript === undefined) {
    const prepare = options.prepare.bind(options);
    return async (input, context) => {
      const request = await prepare(input, context);
      return request instanceof Response || immediate in request ? request : { request };
    };
  }
  if (typeof options.transcript?.read !== 'function') throw new TypeError('Supply a transcript reader');
  const shareEvents = options.transcript.shareEvents === true;
  const read = options.transcript.read.bind(options.transcript);
  const prepare = options.prepare.bind(options);
  return async (input, context) => {
    let question: ConversationInput;
    try {
      question = read(input);
    } catch (error) {
      if (error instanceof DuplicateObservationError) return agentError('invalid_request');
      throw error;
    }
    const { latest, history } = question;
    if (typeof latest !== 'string' || !latest.trim()) return agentError('invalid_request');
    const request = await prepare(input, question, context);
    if (request instanceof Response || immediate in request) return request;
    if ('message' in request || 'history' in request)
      throw new TypeError('The transcript supplies message and history');
    return {
      request,
      dialogue: {
        message: latest,
        history,
        screenEvents: shareEvents && 'events' in question ? publicEvents.parse(question.events) : undefined,
      },
    };
  };
}
