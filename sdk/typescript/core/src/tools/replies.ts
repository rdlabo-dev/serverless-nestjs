import { offeredChoices } from '../context/choices.js';
import prompts from '../loop/prompts.js';
import { messageInput } from './message-input.js';
import { defineTerminalTool } from './terminal.js';

/** Names of the built-in terminal replies: direct answer, question, blocker explanation. */
export const ReplyTool = Object.freeze({
  Answer: 'answer_question',
  Ask: 'ask_user',
  Blocker: 'explain_blocker',
} as const);
export type ReplyTool = (typeof ReplyTool)[keyof typeof ReplyTool];

export interface TextReply {
  /** The reply text shown to the user. */
  message: string;
  /** Presentation hint only. Never authorizes a tool call. */
  clarification?: 'yes_no' | 'none';
  /** Two to four localized choices copied verbatim from the message, in supplied order. */
  replyOptions?: string[];
}

export const languageInstructions = prompts.language;

function clarify(message: string, options: unknown, kind: TextReply['clarification']): TextReply {
  const fallback: TextReply = { message, clarification: 'none' };
  if (!Array.isArray(options) || options.length < 2 || options.length > 4) return fallback;
  const labels = Array.from(options, value => (typeof value === 'string' ? value.trim() : ''));
  if (labels.some(label => !label || label.length > 120)) return fallback;
  if (!offeredChoices(message, labels)) return fallback;
  return {
    message,
    clarification: kind === 'yes_no' && labels.length === 2 ? 'yes_no' : 'none',
    replyOptions: labels,
  };
}

// A name alone never grants the privileges of a terminal reply.
const replies = new WeakMap<object, 'answer' | 'question' | 'limitation' | 'operation'>();
export function registerPresentation(tool: object) {
  replies.set(tool, 'operation');
}

export function isBuiltinReply(tool: object) {
  return replies.has(tool);
}

export function replyKind(tool: object) {
  // Presentation proposals carry text but are never eligible for a reply-only repair.
  const kind = replies.get(tool);
  return kind === 'operation' ? undefined : kind;
}

// The output schema validates the decoded JSON. A text limit on its envelope
// would also count keys, punctuation and escape sequences.
export function jsonReplies() {
  return buildReplies<TextReply>({}, reply => reply, undefined).tools;
}

interface ReplyOptions {
  maxLength?: number;
  descriptions?: Partial<Record<ReplyTool, string>>;
}

export function replyTools<R extends object>(
  options: ReplyOptions & { format: (reply: TextReply) => R },
): ReturnType<typeof buildReplies<R>>;
export function replyTools(options?: ReplyOptions & { format?: never }): ReturnType<typeof buildReplies<TextReply>>;
export function replyTools<R extends object>(options: ReplyOptions & { format?: (reply: TextReply) => R } = {}) {
  const limit = options.maxLength ?? 1200;
  if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('Invalid answer length');
  return options.format ? buildReplies(options, options.format, limit) : buildReplies(options, reply => reply, limit);
}

function buildReplies<R extends object>(
  options: ReplyOptions,
  format: (reply: TextReply) => R,
  limit: number | undefined,
) {
  const text = messageInput('answer', limit);
  const description = options.descriptions;
  function plain<Name extends typeof ReplyTool.Answer | typeof ReplyTool.Blocker>(name: Name, fallback: string) {
    return defineTerminalTool(name, description?.[name] ?? fallback, text, ({ message }) => format({ message }));
  }
  const answer = plain(
    ReplyTool.Answer,
    'Answer directly using available evidence. For writing requests supply the complete requested drafts or revision. Do not claim actions that have not been taken.',
  );
  const blocker = plain(
    ReplyTool.Blocker,
    'Explain the exact blocker or contradictory premise and ask for the smallest correction. Never offer an unavailable action or claim success.',
  );
  const ask = defineTerminalTool(
    ReplyTool.Ask,
    description?.[ReplyTool.Ask] ??
      'Ask one question for missing information. Include any choices verbatim in the question and in options. Set clarification to "yes_no" only for a yes/no question with both localized answers. Otherwise use "none". For free text use an empty array.',
    messageInput('question', limit),
    ({ message, options, clarification }) => format(clarify(message, options, clarification)),
  );
  replies.set(answer, 'answer');
  replies.set(ask, 'question');
  replies.set(blocker, 'limitation');
  return { tools: [answer, blocker, ask], ask, answer, blocker };
}
