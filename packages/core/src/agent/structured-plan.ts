import { checkBoundTool } from '../tools/contract.js';
import { lookupQuestion } from '../routing/questions.js';
import { jsonBytes } from '../context/outputs.js';
import type { ChoiceQuestion } from '../routing/jev.js';
import { ReplyTool, replyKind, languageInstructions } from '../tools/replies.js';
import type { TurnTool } from '../loop/turn.js';
import type { StructuredQuery, StructuredStep } from './structured.js';

export type DialogueMessage = { role: 'user' | 'assistant'; content: string };
export interface AnswerStep extends StructuredStep {
  // Generate prose from an already completed read. Only the draft is retried.
  answer(
    this: void,
    instructions: string,
    facts: object,
    options?: { includeQuestion?: boolean },
  ): Promise<string | undefined>;
}

type Tool<Context, Reply> = StructuredQuery['tools'][number] &
  TurnTool<Context & AnswerStep, Reply> & { presentation?: boolean };
interface Selection<Context, Reply> {
  /** Tools offered for this selection. */
  tools: readonly Tool<Context, Reply>[];
  /** Force a call to this tool when the selection is active. */
  required?: string;
  /** Step instructions for this selection; falls back to the plan's. */
  instructions?: string;
  /** Correction appended to the step instructions on retry. */
  retryInstructions?: string;
  /** Model-visible facts sent with this selection. */
  data?: object;
}

export interface StructuredPlan<Context, Reply> extends Selection<Context, Reply> {
  // Complete dialogue including the latest user message. Defaults to the question.
  dialogue?: readonly DialogueMessage[];
  // Only declare authorized, side-effect-free lookups here. A rejected
  // proposal may be reconsidered within this set, never across all tools.
  directReads?: {
    tools: readonly Tool<Context, Reply>[];
    // Topic reads are eligible for repair only within their active selection.
    grouped?: readonly Tool<Context, Reply>[];
    lookupKey?: string;
    guidance?: string;
    instructions?(name: string): string;
  };
  // The default tools remain the fail-closed selection for missing or
  // invalid classifications. Each known value selects its own capabilities.
  branches?: Record<
    string,
    {
      instructions: string;
      choices: Record<string, Selection<Context, Reply> & { description: string }>;
    }
  >;
  /** Per-branch tool selections chosen when every `when` key matches the classification. */
  routes?: readonly (Selection<Context, Reply> & { when: Record<string, string> })[];
  /** Progress callback for the interpret and answer stages. */
  onProgress?(stage: 'interpret' | 'answer'): Promise<void>;
  /** Tool names that trigger the answer progress stage. Does not grant execution privileges. */
  answerTools?: readonly string[];
  /** Character limit for evidence drafts and automatically created text replies. @default 1200 */
  maxAnswerLength?: number;
}

const retry =
  'The previous step did not validate. Pick one advertised tool. Recover missing arguments from the request and conversation, preserving unchanged constraints. Use only supplied references. Ask one question only for missing information.';
const system = (content: string) => ({ role: 'system' as const, content });
const data = (value: object) => ({ role: 'user' as const, content: JSON.stringify(value) });

export function preparePlan<C, R>(plan: StructuredPlan<C, R>, question: string) {
  const dialogue = plan.dialogue?.length ? plan.dialogue : [{ role: 'user' as const, content: question }];
  const current = dialogue.at(-1);
  const progress = plan.onProgress;
  const reads = plan.directReads;
  const candidates = reads?.tools ?? [];
  const names = new Set(candidates.map((t) => t.name));
  const authorized = new Set<object>([...candidates, ...(reads?.grouped ?? [])]);
  if (candidates.length && plan.required) throw new TypeError('Choose directReads or a required tool');
  const readQuestion = lookupQuestion(candidates, reads?.guidance);
  const direct = candidates.map((tool) => ({
    when: { read: tool.name },
    tools: [tool],
    required: tool.name,
    instructions: reads?.instructions?.(tool.name),
  }));
  if (candidates.length && plan.routes?.some((route) => Object.hasOwn(route.when, 'read')))
    throw new TypeError('directReads reserves the read classification');
  const questions: Record<string, ChoiceQuestion> = Object.create(null);
  const branches = Object.entries(plan.branches ?? {}).flatMap(([key, { instructions, choices }]) => {
    if (key === 'difficulty' || (candidates.length && key === 'read'))
      throw new TypeError('Reserved classification: ' + key);
    if (!key.trim() || Object.keys(choices).length < 2)
      throw new TypeError('An intent needs a name and at least two choices');
    questions[key] = {
      type: 'choice',
      instructions,
      criteria: Object.fromEntries(Object.entries(choices).map(([name, item]) => [name, item.description])),
    };
    return Object.entries(choices).map(([value, selection]) => ({ ...selection, when: { [key]: value } }));
  });
  const routes = [...direct, ...branches, ...(plan.routes ?? [])];
  const answers = new Set<string>(plan.answerTools ?? Object.values(ReplyTool));
  for (const selection of [plan, ...routes]) {
    for (const tool of selection.tools) {
      checkBoundTool(tool);
      if (tool.presentation) answers.add(tool.name);
    }
  }
  const limit = plan.maxAnswerLength ?? 1200;
  if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('Invalid answer length');
  const draft = {
    name: ReplyTool.Answer,
    description: 'Write the final visible answer using only the supplied evidence.',
    strict: true,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { message: { type: 'string', minLength: 1, maxLength: limit } },
      required: ['message'],
    },
  };
  function parse(args: unknown) {
    if (
      !args ||
      typeof args !== 'object' ||
      Array.isArray(args) ||
      !Object.hasOwn(args, 'message') ||
      !('message' in args) ||
      typeof args.message !== 'string' ||
      Object.keys(args).length !== 1
    )
      return;
    const message = args.message.trim();
    return message && message.length <= limit ? message : undefined;
  }
  const alternative = candidates.length
    ? {
        tools: candidates,
        required: undefined,
        input: [
          system(
            [
              plan.instructions,
              'The reviewer rejected the proposed lookup. Reconsider which of the available reads matches the request and verify its arguments.',
            ]
              .filter(Boolean)
              .join(' '),
          ),
          ...(plan.data ? [data(plan.data)] : []),
          ...dialogue,
        ],
      }
    : undefined;
  let rejectedRead: string | undefined;
  function prepare(attempt: number, metadata: Record<string, string | undefined>) {
    // A live record can signal a topic switch. A reference cannot override
    // a lookup, and rejecting the direct read restores the lookup scope.
    const key = reads?.lookupKey;
    const label = key && metadata[key];
    const choices = key && plan.branches?.[key]?.choices;
    const known = choices && label && Object.hasOwn(choices, label);
    const lookup = known && label !== 'other' ? choices[label] : undefined;
    // Jev can return a valid direct read without a valid topic. Never let
    // that partial answer (or a retry) widen the default evidence set.
    const fallback = key && !known && (rejectedRead || !plan.tools.some((tool) => tool.name === metadata.read));
    if (rejectedRead && alternative && !lookup && !fallback)
      return {
        ...alternative,
        input: [...alternative.input, data({ rejectedRead })],
      };
    const route = fallback
      ? undefined
      : routes.find(({ when }) => Object.entries(when).every(([key, value]) => metadata[key] === value));
    const required = route?.required;
    const containsRead = (selection: Selection<C, R>) => selection.tools.some((tool) => tool.name === required);
    // A read owned by a different topic is not a general topic switch.
    const unrelated =
      choices &&
      Object.entries(choices).some(([name, group]) => name !== 'other' && name !== label && containsRead(group));
    const member = lookup && required && containsRead(lookup);
    const allowed = member || (required && !unrelated && containsRead(plan));
    const selection: Selection<C, R> = lookup && (rejectedRead || !allowed) ? lookup : (route ?? plan);
    const instructions = selection.instructions ?? plan.instructions;
    const correction = attempt ? (selection.retryInstructions ?? plan.retryInstructions ?? retry) : '';
    const text = [instructions, correction].filter(Boolean).join(' ');
    // Narrowing the action within a topic must retain that topic's projection.
    const facts = selection.data ?? (member ? lookup?.data : undefined) ?? plan.data;
    return {
      tools: selection.tools,
      required: selection.required,
      input: [
        ...(text ? [system(text)] : []),
        ...(facts ? [data(facts)] : []),
        ...dialogue,
        ...(rejectedRead ? [data({ rejectedRead })] : []),
      ],
    };
  }
  return {
    prepare,
    currentQuestion: current?.role === 'user' && current.content === question ? current : undefined,
    readQuestion,
    questions,
    estimates() {
      const queries = [prepare(0, {}), ...routes.map((route) => prepare(0, route.when))];
      if (alternative) queries.push(alternative);
      return queries;
    },
    isRead: (tool: object) => authorized.has(tool),
    replyForRead(target: string, required?: string) {
      const read = required ?? rejectedRead;
      return read && names.has(read) ? plan.tools.find((tool) => tool.name === target && replyKind(tool)) : undefined;
    },
    readCompleted() {
      rejectedRead = undefined;
    },
    reconsiderRead(required?: string) {
      if (required && names.has(required)) rejectedRead = required;
    },
    progress: progress && (() => progress('interpret')),
    selected:
      progress &&
      (async (name: string) => {
        if (answers.has(name)) await progress('answer');
      }),
    answerFor(
      compose: StructuredStep['compose'],
      outputBytes: number,
      outputInstructions?: string,
    ): AnswerStep['answer'] {
      return async (instructions, facts, options) => {
        // A draft requires all its facts. Let Evidence use its app-provided
        // fallback instead of asking the model to guess at omitted values.
        if (jsonBytes(facts) > outputBytes) return;
        await progress?.('answer');
        const history = options?.includeQuestion === false ? dialogue.slice(0, -1) : dialogue;
        return compose(
          [
            system([languageInstructions, instructions, outputInstructions].filter(Boolean).join(' ')),
            ...history,
            data(facts),
          ],
          draft,
          parse,
        );
      };
    },
  };
}
