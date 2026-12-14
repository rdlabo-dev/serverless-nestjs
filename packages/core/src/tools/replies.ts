import { z } from 'zod';
import { clarification } from '../context/schema.js';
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
  clarification?: z.infer<typeof clarification>;
  /** Two to four localized choices copied verbatim from the message, in supplied order. */
  replyOptions?: string[];
}

export const languageInstructions =
  'Use the requested language for replies and choices. Otherwise follow the user’s language.';

const choices = z.array(z.string().trim().min(1).max(120)).min(2).max(4);
// At most four choices. Try each display order, consuming each occurrence once.
function containsChoices(text: string, labels: string[], start = 0): boolean {
  if (!labels.length) return true;
  return labels.some((label, index) => {
    const at = text.indexOf(label, start);
    return (
      at >= 0 &&
      containsChoices(
        text,
        labels.filter((_, i) => i !== index),
        at + label.length,
      )
    );
  });
}

function clarify(message: string, options: unknown, kind: TextReply['clarification']): TextReply {
  const labels = choices.safeParse(options).data;
  const fallback: TextReply = { message, clarification: 'none' };
  if (!labels) return fallback;
  const question = message.normalize();
  // Compare canonical Unicode forms without rewriting the displayed labels.
  const keys = labels.map((label) => label.normalize());
  if (new Set(keys).size !== labels.length || !containsChoices(question, keys)) return fallback;
  return { message, clarification: kind === 'yes_no' && labels.length === 2 ? 'yes_no' : 'none', replyOptions: labels };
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

interface ReplyOptions {
  maxLength?: number;
  descriptions?: Partial<Record<ReplyTool, string>>;
}

export function replyTools<R extends object>(
  options: ReplyOptions & { format: (reply: TextReply) => R },
): ReturnType<typeof buildReplies<R>>;
export function replyTools(options?: ReplyOptions & { format?: never }): ReturnType<typeof buildReplies<TextReply>>;
export function replyTools<R extends object>(options: ReplyOptions & { format?: (reply: TextReply) => R } = {}) {
  return options.format ? buildReplies(options, options.format) : buildReplies(options, (reply) => reply);
}

function buildReplies<R extends object>(options: ReplyOptions, format: (reply: TextReply) => R) {
  const limit = options.maxLength ?? 1200;
  if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('Invalid answer length');
  const text = z.strictObject({ message: z.string().min(1).max(limit) });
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
    text
      .extend({
        clarification: clarification.optional(),
        // Preserve the question even when a provider returns malformed choices.
        options: z
          .unknown()
          .optional()
          .meta({ type: 'array', items: { type: 'string' }, maxItems: 4 }),
      })
      .meta({ required: ['message', 'options', 'clarification'] }),
    ({ message, options, clarification }) => format(clarify(message, options, clarification)),
  );
  replies.set(answer, 'answer');
  replies.set(ask, 'question');
  replies.set(blocker, 'limitation');
  return { tools: [answer, blocker, ask], ask, answer, blocker };
}
