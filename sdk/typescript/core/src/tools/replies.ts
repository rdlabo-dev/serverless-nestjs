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
const replies = new WeakMap<object, 'answer' | 'question' | 'limitation'>();
export function isBuiltinReply(tool: object) {
  return replies.has(tool);
}

export function replyKind(tool: object) {
  return replies.get(tool);
}

// The output schema validates the decoded JSON. A text limit on its envelope
// would also count keys, punctuation and escape sequences.
export function jsonReplies() {
  return buildReplies(undefined).tools;
}

export function replyTools() {
  return buildReplies(1200);
}

function buildReplies(limit: number | undefined) {
  const text = messageInput('answer', limit);
  function plain<Name extends typeof ReplyTool.Answer | typeof ReplyTool.Blocker>(name: Name, description: string) {
    return defineTerminalTool(name, description, text, ({ message }) => ({ message }));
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
    'Ask one question for missing information. Include any choices verbatim in the question and in options. Set clarification to "yes_no" only for a yes/no question with both localized answers. Otherwise use "none". For free text use an empty array.',
    messageInput('question', limit),
    ({ message, options, clarification }) => clarify(message, options, clarification),
  );
  replies.set(answer, 'answer');
  replies.set(ask, 'question');
  replies.set(blocker, 'limitation');
  return { tools: [answer, blocker, ask], ask, answer, blocker };
}
