interface Schema {
  type?: string;
  items?: { type: string };
  properties?: Record<
    string,
    | {
        type: string;
        minimum?: number;
        enum?: string[];
        items?: { type: string };
      }
    | undefined
  >;
}

export interface Trace {
  events: {
    type: string;
    stepId?: number;
    stage?: string;
    name?: string;
    status?: string;
    model?: string;
    verdict?: string;
    targetStepId?: number;
    selected?: string;
    tokens?: number;
    totalTokens?: number;
    durationMs?: number;
  }[];
  status?: number;
  finishReason: string;
  args?: Record<string, string | number>;
  result?: unknown;
  answer: string;
  model: { name: string; description: string; inputSchema: Schema }[];
  reviews: {
    state: {
      proposal: {
        name?: string;
        args?: unknown;
        text?: string;
        calls?: { name: string; args: unknown }[];
        answer?: string;
      };
    };
    decision: string;
  }[];
}

export const tabs = ['Model', 'Reviewer', 'Events', 'MCP'] as const;
export type View = (typeof tabs)[number];

function fields(schema: Schema) {
  if (!schema.properties) return schema.items ? schema.items.type + '[]' : (schema.type ?? '—');
  return Object.entries(schema.properties)
    .map(([name, item]) => {
      if (!item) return '';
      const type = item.enum?.join(' | ') ?? (item.items ? item.items.type + '[]' : item.type);
      return name + ' · ' + type + (item.minimum == null ? '' : ' ≥ ' + item.minimum);
    })
    .join(', ');
}

export function inspect(trace: Trace, tab: Exclude<View, 'MCP'>) {
  const rows: [string, string][] = [];
  let data: unknown;
  switch (tab) {
    case 'Model': {
      data = { tools: trace.model, arguments: trace.args, result: trace.result };
      for (const tool of trace.model)
        rows.push(['Name', tool.name], ['Description', tool.description], ['Input schema', fields(tool.inputSchema)]);
      if (trace.args)
        rows.push(['Arguments', JSON.stringify(trace.args)], ['Tool result', JSON.stringify(trace.result) ?? '—']);
      break;
    }
    case 'Events':
      data = trace.events;
      for (const e of trace.events) {
        const tokens = e.tokens ?? e.totalTokens;
        rows.push([
          (e.stepId ? '#' + e.stepId + ' ' : '') + e.type,
          [
            e.stage,
            e.name,
            e.model,
            e.selected,
            e.targetStepId && '→ #' + e.targetStepId,
            e.verdict,
            e.status,
            tokens != null && tokens + ' tokens',
            e.durationMs != null && e.durationMs.toFixed(1) + ' ms',
          ]
            .filter(Boolean)
            .join(' · '),
        ]);
      }
      break;
    case 'Reviewer':
      data = trace.reviews;
      for (const { state, decision } of trace.reviews) {
        const call =
          state.proposal.calls?.[0] ??
          (state.proposal.name ? { name: state.proposal.name, args: state.proposal.args } : undefined);
        rows.push(
          call
            ? ['Tool call', call.name + '(' + JSON.stringify(call.args) + ')']
            : ['Answer', state.proposal.answer ?? state.proposal.text ?? ''],
          ['Decision', decision],
        );
      }
      break;
  }
  if (!rows.length) rows.push([tab, 'No activity for this run']);
  return { rows, json: JSON.stringify(data, null, 2) };
}

interface Definition {
  name: string;
  description: string;
  inputSchema: Schema;
  outputSchema?: Schema;
  annotations: { readOnlyHint: boolean };
}

export function inspectDefinitions(tools: Definition[]) {
  const rows: [string, string][] = [];
  for (const tool of tools) {
    rows.push(
      ['Name', tool.name],
      ['Description', tool.description],
      ['Input schema', fields(tool.inputSchema)],
      ['Output schema', tool.outputSchema ? fields(tool.outputSchema) : '—'],
      ['Read only', String(tool.annotations.readOnlyHint)],
    );
  }
  return { rows, json: JSON.stringify(tools, null, 2) };
}
