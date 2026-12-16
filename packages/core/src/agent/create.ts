import { automaticDecisions } from '../routing/model-decisions.js';
import { isRead } from '../tools/reads.js';
import { delegated, type ActionAgent, type ReadAgent } from './delegation.js';
import { resumable } from '../tools/confirmation.js';
import { actionDefinition, type PortableAction, readDefinition, type PortableRead } from '../tools/registry.js';
import { stateStore } from '../conversation/thread-store.js';
import { requiresOwner, type OwnedCatalog } from '../tools/collection.js';
import {
  checkLimitPlacement,
  type ReservationLimits,
  validateLimits,
  type NoTopLevelLimits,
  type InvocationLimits,
} from '../usage/invocation.js';
import type { ExecutionConfig } from '../tools/confirmation.js';
import { executionFor } from './interrupt.js';
import { resolveStorage, checkModelHistory } from '../conversation/store.js';
import { registrationKeys } from './settings.js';
import { snapshotOptions, type HostAuthorized } from './admission.js';
import { agentPermissions, type ToolServices, type AgentOperation } from '../tools/registry.js';
import { directAssistant, isDirect, type DirectAssistantOptions, type DirectEntry } from './direct.js';
import type { AgentAuth } from './authorization.js';
import { bindAgent } from './conversation.js';
import type { ScopedAgent, Agent, AuthenticatedAgent } from './contracts.js';
import { checkPlacement, allowanceOptions, type BudgetOptions } from './request.js';
import type { TokenAllowance } from '../usage/budget.js';

export type Provider = DirectAssistantOptions['provider'];
type Approval = ExecutionConfig & { interrupts: true; checkpoints?: false };
type Durability<C extends object> =
  | { execution?: never }
  | ({
      storage: import('../conversation/store.js').AssistantStorage & {
        conversations: Required<import('../conversation/thread-store.js').ThreadStore>;
      };
    } & (
      | { execution: ExecutionConfig; budget?: BudgetOptions & { reserve?: never }; tools: Record<string, DirectEntry<C>> }
      | { execution: Approval; tools: object; budget?: (BudgetOptions & { reserve?: never }) | {
          approval: import('../usage/policy.js').ApprovalBudget;
          reserve(tokens: number): Promise<{ reply: Response } | (import('../usage/budget.js').TokenGrant & {
            admitTool(name: string): boolean;
          })>;
        } }
    ));
type PublicSettings =
  | Exclude<
      (typeof registrationKeys)[number],
      'threads' | 'tools' | 'budget' | 'maxSteps' | 'maxTurnTokens' | 'limits' | 'execution' | 'onEvent' | 'auth'
    >
  | keyof import('./admission.js').WithoutRequest
  | 'prepare'
  | 'reply'
  | 'presentation';
export type Config<O, C extends object, N extends string, Entry = DirectEntry<C>> = O extends { tools?: unknown; budget?: unknown }
  ? NoTopLevelLimits &
      HostAuthorized &
      Pick<O, Extract<keyof O, PublicSettings>> & {
        limits?: InvocationLimits;
        onUsage?: never;
        interrupts?: never;
        timeZone?: string;
        calendar?: never;
        stepSchema?: never;
        ephemeral?: never;
        output?: never;
        onEvent?: import('../conversation/event-types.js').Observer;
        signal?: never;
        threadId?: never;
        memory?: never;
        context?: never;
        threads?: never;
        budget?: BudgetOptions | (Exclude<O['budget'], TokenAllowance> & ReservationLimits);
      } & Durability<C> &
      (object extends C
        ? Pick<O, 'tools'>
        : { tools: Record<N, Entry> })
  : never;
type ModelOptions = Omit<DirectAssistantOptions, 'provider' | 'models'> & {
  model: Provider;
  reviewer?: Provider;
  provider?: never;
  models?: never;
};
export type AgentOptions<C extends object = object, Name extends string = string> = Config<DirectAssistantOptions | ModelOptions, C, Name>;

// Only the built-in, agent-local history supports anonymous conversations.
type LocalHistory = { storage?: { conversations?: never } & import('../conversation/store.js').AssistantStorage };
type Catalog = Record<string, object>;
type PortableEntry<T extends Catalog> = Extract<T[keyof T], AgentOperation<never>>;
type Services<T extends Catalog> = [PortableEntry<T>] extends [never]
  ? object
  : ToolServices<Record<string, PortableEntry<T>>>;
type ProtectedTools = Record<string, AgentOperation<never, true>>;
export type AuthenticatedAgentOptions<T extends ProtectedTools, P> = ProtectedOptions<AgentOptions<never>, T, P>;
export type ProtectedOptions<Options, T extends ProtectedTools, P> = OmitAuth<Options> & {
  tools: T;
  auth: AgentAuth<P, ToolServices<NoInfer<T>>>;
};
type OmitAuth<T> = T extends unknown ? Omit<T, 'auth' | 'tools'> : never;
type Local<O> = O extends { execution: ExecutionConfig } ? false
  : 'storage' extends keyof O ? O extends LocalHistory ? true : false : true;
type ModeOf<O> = O extends { execution: infer E extends ExecutionConfig } ? E : undefined;
type SingleName<N extends string, All = N> = N extends unknown
  ? [All] extends [N] ? string extends N ? false : true : false : never;
// Only stateless children with public reads or a single named action may be delegated.
type LocalAgent<O, T extends Catalog, N extends string = keyof T & string> =
  [keyof T] extends [never] ? Agent<Services<T>, never>
  : Extract<keyof O, 'budget' | 'storage' | 'modelHistory'> extends never
    ? T extends Record<string, PortableRead<object, unknown, false>> ? ReadAgent<N>
      : T extends Record<string, PortableAction<object>>
        ? SingleName<N> extends true ? ActionAgent<N> : Agent<Services<T>, N>
        : Agent<Services<T>, N>
    : Agent<Services<T>, N>;
type CatalogAgent<O, T extends Catalog> =
  T extends OwnedCatalog<infer C> ? ScopedAgent<C & Services<T>, string, ModeOf<O>>
  : Local<O> extends true
    ? Extract<T[keyof T], { readonly [requiresOwner]: true }> extends never
      ? LocalAgent<O, T>
      : ScopedAgent<Services<T>, keyof T & string, undefined>
    : ScopedAgent<Services<T>, keyof T & string, ModeOf<O>>;

/** Infer the run contract from a concrete registration, including its authenticated principal. */
export type AgentOf<O> = O extends { auth: AgentAuth<infer P, object> }
  ? AuthenticatedAgent<P, ModeOf<O>>
  : O extends { tools: infer T extends Catalog }
    ? CatalogAgent<O, T>
    : Local<O> extends true ? Agent : ScopedAgent<object, string, ModeOf<O>>;

type Keys<T> = T extends unknown ? keyof T : never;
type ExactKeys<T, Shape> = Record<Exclude<Keys<T>, Keys<Shape>>, never>;
type RegisteredModels<O> = O extends { provider: { models: Record<string, infer Id> } & ((...args: never[]) => unknown) }
  ? { models?: Partial<Record<keyof O['provider']['models'], Id>> }
  : unknown;
type DurableCatalog<O> = O extends { tools: infer T }
  ? Extract<T[keyof T], { readonly [delegated]: true }> extends never
    ? Extract<T[keyof T], { readonly [delegated]: { action: string } }> extends never
      ? unknown : {
          execution: { interrupts: true; checkpoints?: false };
          tools: { [K in keyof T]: T[K] extends { readonly [delegated]: { action: infer N } }
            ? [N] extends [K] ? T[K] : never : T[K] };
        }
    : { execution?: never }
  : unknown;
type Registration<O, Options> = O & DurableCatalog<O> & RegisteredModels<O> & ExactKeys<O, Options> & {
  [K in keyof O as K extends 'limits' | 'execution' ? K : never]:
    ExactKeys<O[K], K extends 'limits' ? InvocationLimits : ExecutionConfig>;
};

// Both entry points infer capabilities and ownership through the same two signatures.
export interface AgentFactory<Options, Scoped> {
  <const O extends Options | Scoped>(options: Registration<O, Options>): AgentOf<O>;
  <T extends ProtectedTools, P, const E extends ExecutionConfig | undefined = undefined, const O extends object = {}>(
    options: ProtectedOptions<Scoped, T, P> & { execution?: E } & Registration<O, Options>,
  ): AuthenticatedAgent<P, E>;
}

export function agentFactory<Options, Scoped, Connection extends { budget?: unknown }>(
  connect: (config: Connection) => import('./conversation.js').Runtime,
): AgentFactory<Options, Scoped> {
  // Admission verifies the scope and durable capabilities that narrow the shared runtime.
  return ((input: object) => registerAgent(input, connect)) as AgentFactory<Options, Scoped>;
}

export const createAgent: AgentFactory<AgentOptions, AgentOptions<never>> = agentFactory((config: DirectAssistantOptions | ModelOptions) => {
  if ('model' in config) {
    const { model, reviewer, ...settings } = config;
    if ('provider' in config || 'models' in config) throw new TypeError('Choose model or provider');
    if (!isDirect({ provider: model }) || (reviewer !== undefined && !isDirect({ provider: reviewer })))
      throw new TypeError('Expected direct models from @agent-inside/core/provider');
    if (!reviewer) return directAssistant({ ...settings, provider: model });
    const judge = typeof reviewer === 'function' ? reviewer(reviewer.models) : reviewer;
    const jev = automaticDecisions.has(judge.jev) ? judge.jev : judge.jev.bind(judge);
    const provider: Provider = Object.assign((selected: Provider['models']) => {
      const primary = typeof model === 'function' ? model(selected) : model;
      return { ...primary, transport: primary.transport.bind(primary), jev };
    }, {
      models: model.models,
      ...(model.supportsMaxOutputTokens === true && { supportsMaxOutputTokens: true as const }),
    });
    return directAssistant({ ...settings, provider });
  }
  if (!isDirect(config)) throw new TypeError('Use @agent-inside/core/ai-sdk for AI SDK models');
  return directAssistant(config);
});

function registerAgent<Connection extends { budget?: unknown }>(
  input: object,
  connect: (config: Connection) => import('./conversation.js').Runtime,
) {
  const options = input as
    | AgentOptions
    | AgentOptions<never>
    | (OmitAuth<AgentOptions<never>> & { tools: ProtectedTools; auth: AgentAuth<unknown, object> });
  checkPlacement(options, 'agent');
  if ('onUsage' in options) throw new TypeError('Use turn.usage or the run.completed event');
  if ('interrupts' in options) throw new TypeError('Configure execution on createAgent');
  if (options.memory !== undefined || options.threads !== undefined)
    throw new TypeError('Use storage.conversations at startup and context at run time');
  if (
    options.prepare !== undefined ||
    options.reply !== undefined ||
    options.presentation !== undefined ||
    options.stepSchema !== undefined
  )
    throw new TypeError('Supply schema, prepare and reply together');
  const snapshot = snapshotOptions(options, registrationKeys);
  const { auth, onEvent, limits, execution, timeZone, ...config } = snapshot;
  if ('auth' in snapshot && typeof auth?.session !== 'function') throw new TypeError('Invalid agent auth');
  if (config.tools && typeof config.tools === 'object' && !Array.isArray(config.tools))
    config.tools = { ...config.tools };
  const ceilings = validateLimits(limits);
  const select = agentPermissions(config.tools ?? {}, auth);
  if (config.storage !== undefined) config.storage = resolveStorage(config.storage);
  checkModelHistory(config.modelHistory, 'modelHistory');
  const { budget, storage } = config;
  if (budget && typeof budget === 'object') {
    checkLimitPlacement(budget, 'budget');
    if ('scope' in budget) throw new TypeError('Use budget.accountId');
  }
  const connection: { budget?: object } = config;
  if (budget && typeof budget === 'object' && !('reserve' in budget)) connection.budget = allowanceOptions(budget);
  const account = connection.budget;
  const runtime = connect(connection as Connection);
  const services = executionFor(execution, runtime, storage?.conversations && stateStore(storage.conversations), account);
  if (services?.checkpoints && account && 'reserve' in account)
    throw new TypeError('Checkpoints require an identifiable token allowance');
  const tools = Object.values(config.tools ?? {});
  const delegates = tools.some(tool => delegated in tool);
  for (const tool of tools) {
    if (!(delegated in tool)) continue;
    if (tool[delegated] !== true) {
      if (!services?.interrupts || services.checkpoints) throw new TypeError('Delegated actions require interrupts only');
    } else if (execution) throw new TypeError('Delegation requires a non-durable parent');
  }
  const childAction = tools.length === 1 && actionDefinition in tools[0] && runtime.catalog.length === 1 &&
    resumable.has(runtime.catalog[0]) ? runtime.catalog[0] : undefined;
  return bindAgent(runtime, {
    delegates, childAction,
    eligible: !auth && !storage && !execution && !account && !config.modelHistory &&
      !delegates && tools.length > 0 && (!!childAction || (tools.every(tool => readDefinition in tool) &&
      runtime.catalog.length === tools.length && runtime.catalog.every(isRead))),
    requiresScope:
      !!storage?.conversations ||
      (!!config.tools && requiresOwner in config.tools) ||
      tools.some(tool => requiresOwner in tool),
    timeZone,
    storage,
    budget: account,
    onEvent,
    limits: ceilings,
    execution: services,
    auth,
    select,
  });
}
