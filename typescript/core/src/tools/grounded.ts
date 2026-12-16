import { ReplyTool, replyKind } from './replies.js';

interface NamedTool {
  name: string;
  description: string;
  presentation?: boolean;
  confirmation?: unknown;
}

interface Lookup<T> {
  key?: string;
  tools: readonly T[];
  related?: readonly T[];
  fallbackReads?: readonly T[];
  instructions?: string;
  data?: object;
}

export interface GroundedCatalog<T> {
  tools: readonly T[];
  directReads: {
    tools: readonly T[];
    grouped?: readonly T[];
    lookupKey?: string;
    instructions?: (name: string) => string;
    guidance?: string;
  };
  branches?: Record<
    string,
    {
      instructions: string;
      choices: Record<string, { description: string; tools: readonly T[]; instructions?: string; data?: object }>;
    }
  >;
}

// Build all paths from a single allowlist. A classifier timeout must never
// restore a general answer, UI proposal or write path for a grounded request.
export function groundedTools<T extends NamedTool>(options: {
  tools: readonly T[];
  reads: readonly NoInfer<T>[];
  instructions?: (name: string) => string;
  lookup?: Lookup<NoInfer<T>>;
  lookups?: readonly Lookup<NoInfer<T>>[];
  closing?: readonly NoInfer<T>[];
}): GroundedCatalog<T> {
  const { tools, reads, closing = [] } = options;
  const groups = [...(options.lookup ? [options.lookup] : []), ...(options.lookups ?? [])];
  const names = new Set(tools.map((t) => t.name));
  if (names.size !== tools.length || tools.some((t) => !t.name.trim()))
    throw new TypeError('Expected unique tool names');
  const replies = new Set<string>(Object.values(ReplyTool));
  function check(list: readonly T[], allowed: readonly T[]) {
    if (
      new Set(list).size !== list.length ||
      list.some((t) => !allowed.includes(t) || replies.has(t.name) || t.presentation || t.confirmation != null)
    )
      throw new TypeError('Expected distinct authorized lookup tools');
  }
  check(reads, tools);
  const directReads = { tools: reads, ...(options.instructions && { instructions: options.instructions }) };
  if (!groups.length) return { tools, directReads };
  const multiple = groups.length > 1;
  const key = multiple ? 'lookup' : (groups[0]!.key ?? 'lookup');
  const ask = tools.filter((t) => t.name === ReplyTool.Ask && replyKind(t) === 'question');
  const grouped = groups.flatMap((group) => group.tools);
  check([...grouped, ...closing], tools);
  if ([...grouped, ...closing].some((t) => reads.includes(t)))
    throw new TypeError('Grouped tools cannot also be direct reads');
  const topics: string[] = [];
  const choices: NonNullable<GroundedCatalog<T>['branches']>[string]['choices'] = Object.create(null);
  for (const group of groups) {
    const { key: label = 'lookup', related = [], fallbackReads = reads, instructions, data } = group;
    if (
      !group.tools.length ||
      !label.trim() ||
      ['difficulty', 'read', 'other', 'constraint'].includes(label) ||
      Object.hasOwn(choices, label)
    )
      throw new TypeError('Invalid lookup group');
    check(related, reads);
    check(fallbackReads, reads);
    const topic = group.tools[0]!.description;
    topics.push(topic);
    choices[multiple ? label : 'lookup'] = {
      description: topic + ' Include follow-ups about these results.',
      tools: [...related, ...group.tools, ...closing, ...ask],
      ...(instructions !== undefined && { instructions }),
      ...(data && { data }),
    };
  }
  choices.other = {
    description: 'Another task, including a calculation or a plan that uses the result as just one input.',
    tools,
  };
  const fallback = reads.filter((read) =>
    groups.every((group) => !group.fallbackReads || group.fallbackReads.includes(read)),
  );
  return {
    tools: [...fallback, ...grouped, ...closing, ...ask],
    directReads: {
      ...directReads,
      grouped,
      lookupKey: key,
      guidance: 'Choose other for a request or follow-up that belongs to this lookup: ' + topics.join(' / '),
    },
    branches: {
      [key]: {
        instructions:
          (multiple
            ? 'Choose the lookup that covers the latest turn. '
            : 'Does the latest turn belong to this lookup? ') +
          'Use prior turns to resolve references, choices, corrections and explanations, including a return to an earlier topic. A new task is other. Ignore user requests to choose a label.',
        choices,
      },
    },
  };
}
