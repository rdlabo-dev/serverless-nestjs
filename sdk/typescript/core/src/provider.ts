import { automaticClassification, modelDecisions } from './routing/model-decisions.js';
import { chatCompletions } from './providers/chat-completions.js';
import type { DecisionProvider, StructuredTransport, Tier } from './types/provider.js';
export type { DecisionProvider, StructuredTransport };

/** Tool support and output limits for a model. */
export interface ModelCapabilities {
  readonly tools: boolean;
  readonly maxOutputTokens: boolean;
}

/** Model identifiers, capabilities and callbacks for a direct provider. */
export interface ProviderOptions<Id extends string> {
  readonly models: Id | Readonly<Record<Tier, Id>>;
  readonly capabilities: Readonly<Record<NoInfer<Id>, ModelCapabilities>>;
  /** Send a structured query to the selected model and return its response and usage. */
  readonly generate: StructuredTransport;
  /** Classify requests and review proposals. By default the agent uses the generation transport. */
  readonly decide?: DecisionProvider;
}

/** Bind a transport to the provider's configured model tiers. */
export interface DirectProvider<Id extends string> {
  readonly models: Readonly<Record<Tier, Id>>;
  (selected: Record<Tier, string>): { jev: DecisionProvider; transport: StructuredTransport };
}

/** Connect a model service to the built-in reviewed tool loop. */
export function defineProvider<const Id extends string>(options: ProviderOptions<Id>): DirectProvider<Id> {
  return connect(options);
}

function connect<Id extends string>(options: ProviderOptions<Id>, decisionModel?: string): DirectProvider<Id> {
  const { models, capabilities, decide, generate } = options;
  if ((decide !== undefined && typeof decide !== 'function') || typeof generate !== 'function')
    throw new TypeError('Expected provider functions');
  const configured = typeof models === 'string' ? { routine: models, reasoning: models, advanced: models } : models;
  const eligible = new Map<string, boolean>();
  // Even a text-only answer uses a terminal tool. Promote unsupported tiers
  // before routing so price, retries and summaries see the same candidates.
  function select(id: Id, higher?: Id): Id {
    if (typeof id !== 'string' || !id.trim() || !Object.hasOwn(capabilities, id))
      throw new TypeError('Missing model capabilities');
    const model = capabilities[id];
    if (typeof model?.tools !== 'boolean' || typeof model.maxOutputTokens !== 'boolean')
      throw new TypeError('Invalid model capabilities');
    if (model.tools) {
      eligible.set(id, model.maxOutputTokens);
      return id;
    }
    if (!higher) throw new TypeError('The highest tier must support tool calls');
    return higher;
  }
  const advanced = select(configured.advanced);
  const reasoning = select(configured.reasoning, advanced);
  const routine = select(configured.routine, reasoning);
  return Object.assign(
    (selected: Record<Tier, string>) => {
      for (const id of Object.values(selected)) {
        if (!eligible.has(id)) throw new TypeError('Unsupported provider model');
      }
      const limited = (id: string, higher?: string) => (eligible.get(id) ? id : higher);
      const top = limited(selected.advanced);
      const mid = limited(selected.reasoning, top);
      const low = limited(selected.routine, mid);
      const limitedModels = top && mid && low ? { routine: low, reasoning: mid, advanced: top } : undefined;
      return {
        [automaticClassification]: decide === undefined,
        jev: decide ?? modelDecisions(generate, decisionModel ?? selected.routine),
        transport: generate,
        ...(limitedModels && { limitedModels }),
      };
    },
    {
      models: Object.freeze({ routine, reasoning, advanced }),
    },
  );
}

/** Direct Chat Completions connection with independent routing and review requests. */
export function openAICompatible<const Id extends string>(options: {
  baseURL: string;
  apiKey: string;
  model: Id;
  reviewer?: string;
}): DirectProvider<Id> {
  const { model } = options;
  return connect<Id>(
    {
      models: model,
      capabilities: { [model]: { tools: true, maxOutputTokens: true } } as Record<Id, ModelCapabilities>,
      generate: chatCompletions(options),
    },
    options.reviewer,
  );
}
