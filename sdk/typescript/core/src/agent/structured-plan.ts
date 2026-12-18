import prompts from '../loop/prompts.js';
import { checkBoundTool } from '../tools/contract.js';
import { lookupQuestion } from '../routing/questions.js';
import { replyKind } from '../tools/replies.js';
import type { StructuredPlan } from '../types/structured-plan.js';

function system(content: string) {
  return { role: 'system' as const, content };
}
function data(value: object) {
  return { role: 'user' as const, content: JSON.stringify(value) };
}

export function preparePlan<C, R>(plan: StructuredPlan<C, R>, question: string) {
  const dialogue = plan.dialogue?.length ? plan.dialogue : [{ role: 'user' as const, content: question }];
  const current = dialogue.at(-1);
  const candidates = plan.directReads?.tools ?? [];
  const byName = new Map(candidates.map(tool => [tool.name, tool]));
  const authorized = new Set<object>(candidates);
  if (candidates.length && plan.required) throw new TypeError('Choose directReads or a required tool');
  const readOnly = plan.tools.every(t => authorized.has(t) || replyKind(t));
  const readQuestion = lookupQuestion(candidates, readOnly);
  for (const tool of authorized) checkBoundTool(tool);
  for (const tool of plan.tools) if (!authorized.has(tool)) checkBoundTool(tool);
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
    if (rejectedRead && alternative)
      return {
        ...alternative,
        input: [...alternative.input, data({ rejectedRead })],
      };
    const read = metadata.read ? byName.get(metadata.read) : undefined;
    const correction = attempt ? (plan.retryInstructions ?? prompts.retryStep) : '';
    const text = [plan.instructions, correction].filter(Boolean).join(' ');
    return {
      tools: read ? [read] : plan.tools,
      required: read?.name ?? plan.required,
      input: [...(text ? [system(text)] : []), ...(plan.data ? [data(plan.data)] : []), ...dialogue],
    };
  }
  return {
    prepare,
    tools: plan.tools,
    currentQuestion: current?.role === 'user' && current.content === question ? current : undefined,
    readQuestion,
    estimates() {
      const queries = [prepare(0, {}), ...candidates.map(tool => prepare(0, { read: tool.name }))];
      if (alternative) queries.push(alternative);
      return queries;
    },
    isRead: (tool: object) => authorized.has(tool),
    replyForRead(target: string, required?: string) {
      const read = required ?? rejectedRead;
      return read && byName.has(read) ? plan.tools.find(tool => tool.name === target && replyKind(tool)) : undefined;
    },
    readCompleted() {
      rejectedRead = undefined;
    },
    reconsiderRead(required?: string) {
      if (required && byName.has(required)) rejectedRead = required;
    },
  };
}
