import { memoryBudgetStore, type BudgetStore } from '../usage/budget-store.js';
import type { PlanResolver } from './request.js';
import { isRead } from '../tools/reads.js';
import { delegated, type ActionAgent, type ReadAgent } from './delegation.js';
import { resumable } from '../tools/confirmation.js';
import { actionDefinition, type PortableAction, readDefinition, type PortableRead } from '../tools/registry.js';
import { stateStore } from '../conversation/thread-store.js';
import { needsOwner, requiresOwner, type OwnedCatalog } from '../tools/collection.js';
import {
  checkLimitPlacement,
  type ReservationLimits,
  validateLimits,
  type NoTopLevelLimits,
  type InvocationLimits,
} from '../usage/invocation.js';
import type { ExecutionConfig } from '../types/approval.js';
import { executionFor, executionKeys } from './interrupt.js';
import { resolveStorage } from '../conversation/store.js';
import { registrationKeys } from './settings.js';
import { checkOrchestration, snapshotOptions, type HostAuthorized } from './admission.js';
import { toolAvailability } from '../tools/access.js';
import type { ToolServices, AgentOperation } from '../tools/registry.js';
import { directAssistant, isDirect, type DirectAssistantOptions, type DirectEntry } from './direct.js';
import type { AgentAuth } from './authorization.js';
import { bindAgent } from './conversation.js';
import type { Runtime } from '../types/runtime.js';
import type { ScopedAgent, Agent, AuthenticatedAgent } from '../types/agent.js';
import { checkPlacement, allowanceOptions, type BudgetOptions } from './request.js';
import type { TokenAllowance, TurnBudget } from '../usage/budget.js';
import type { StructuredPreset as Provider } from './structured.js';
export type { Provider };
type Approval = ExecutionConfig & { interrupts: true; checkpoints?: false };
type Durability<C extends object> =
  | { execution?: never }
  | ({
      storage: import('../conversation/store.js').AssistantStorage & {
        conversations: Required<import('../conversation/thread-store.js').ThreadStore>;
      };
    } & (
      | {
          execution: ExecutionConfig;
          budget?: BudgetOptions & { reserve?: never };
          tools: Record<string, DirectEntry<C>>;
        }
      | {
          execution: Approval;
          tools: object;
          budget?:
            | (BudgetOptions & { reserve?: never })
            | {
                approval: import('../usage/policy.js').ApprovalBudget;
                reserve(tokens: number): Promise<
                  | { reply: Response }
                  | (import('../usage/budget.js').TokenGrant & {
                      admitTool(name: string): boolean;
                    })
                >;
              };
        }
    ));
type PublicSettings = 'model' | 'instructions' | 'storage' | 'rates' | 'modelInputBytes' | 'maxToolOutputBytes';
export type Config<O, C extends object, N extends string, Entry = DirectEntry<C>> = O extends {
  tools?: unknown;
  budget?: unknown;
}
  ? Omit<NoTopLevelLimits, 'maxToolOutputBytes'> &
      HostAuthorized &
      Pick<O, Extract<keyof O, PublicSettings>> & {
        limits?: InvocationLimits;
        onUsage?: never;
        interrupts?: never;

        calendar?: never;
        ephemeral?: never;
        output?: never;
        onEvent?: import('../types/events.js').Observer;
        signal?: never;
        threadId?: never;
        memory?: never;
        context?: never;
        threads?: never;
        budget?: BudgetOptions | (Exclude<O['budget'], TokenAllowance> & ReservationLimits);
      } & Durability<C> &
      (object extends C ? Pick<O, 'tools'> : { tools: Record<N, Entry> })
  : never;
type DirectModel = Omit<DirectAssistantOptions, 'provider' | 'models'> & { model: Provider };
// The adapter carries its runtime so the root never loads optional peers.
export const connectModel = Symbol('connectModel');
export type AdapterSettings = Omit<DirectAssistantOptions, 'provider' | 'models' | 'tools' | 'budget'> & {
  tools?: Record<string, AgentOperation<object>>;
  budget?: TurnBudget | TokenAllowance;
};
export interface AdapterModel<R = unknown> {
  [connectModel](settings: AdapterSettings): R;
}
type AdaptedModel<R = unknown> = AdapterSettings & {
  model: AdapterModel<R>;
};
type InternalOptions<C extends object = object> = Config<DirectModel | AdaptedModel, C, string>;
// Only the built-in, agent-local history supports anonymous conversations.
type LocalHistory = {
  storage?: { conversations?: never } & import('../conversation/store.js').AssistantStorage;
};
type Catalog = Record<string, object>;
type PortableEntry<T extends Catalog> = Extract<T[keyof T], AgentOperation<never>>;
type Services<T extends Catalog> = [PortableEntry<T>] extends [never]
  ? object
  : ToolServices<Record<string, PortableEntry<T>>>;
type ProtectedTools = Record<string, AgentOperation<never>>;
export type ProtectedOptions<Options, T extends ProtectedTools, P> = OmitAuth<Options> & {
  tools: T;
  auth: AgentAuth<P, ToolServices<NoInfer<T>>>;
};
type OmitAuth<T> = T extends unknown ? Omit<T, 'auth' | 'tools'> : never;
type Local<O> = O extends { execution: ExecutionConfig }
  ? false
  : 'storage' extends keyof O
    ? O extends LocalHistory
      ? true
      : false
    : true;
type ModeOf<O> = O extends { execution: infer E extends ExecutionConfig } ? E : undefined;
type SingleName<N extends string, All = N> = N extends unknown
  ? [All] extends [N]
    ? string extends N
      ? false
      : true
    : false
  : never;
// Only stateless children with public reads or a single named action may be delegated.
type LocalAgent<O, T extends Catalog, N extends string = keyof T & string> = [keyof T] extends [never]
  ? Agent<Services<T>>
  : Extract<keyof O, 'budget' | 'storage'> extends never
    ? T extends Record<string, PortableRead<object, unknown>>
      ? ReadAgent
      : T extends Record<string, PortableAction<object>>
        ? SingleName<N> extends true
          ? ActionAgent<N>
          : Agent<Services<T>>
        : Agent<Services<T>>
    : Agent<Services<T>>;
type CatalogAgent<O, T extends Catalog> =
  T extends OwnedCatalog<infer C>
    ? ScopedAgent<C & Services<T>, ModeOf<O>>
    : Local<O> extends true
      ? Extract<T[keyof T], { readonly [requiresOwner]: true }> extends never
        ? LocalAgent<O, T>
        : ScopedAgent<Services<T>, undefined>
      : ScopedAgent<Services<T>, ModeOf<O>>;

/** Infer the run contract from a concrete registration, including its authenticated principal. */
type Registered<O> = O extends { auth: AgentAuth<infer P, object> }
  ? AuthenticatedAgent<P, ModeOf<O>>
  : O extends { tools: infer T extends Catalog }
    ? CatalogAgent<O, T>
    : Local<O> extends true
      ? Agent
      : ScopedAgent<object, ModeOf<O>>;

type Keys<T> = T extends unknown ? keyof T : never;
type ExactKeys<T, Shape> = Record<Exclude<Keys<T>, Keys<Shape>>, never>;
type DurableCatalog<O> = O extends { tools: infer T }
  ? Extract<T[keyof T], { readonly [delegated]: true }> extends never
    ? Extract<T[keyof T], { readonly [delegated]: { action: string } }> extends never
      ? unknown
      : {
          execution: { interrupts: true; checkpoints?: false };
          tools: {
            [K in keyof T]: T[K] extends { readonly [delegated]: { action: infer N } }
              ? [N] extends [K]
                ? T[K]
                : never
              : T[K];
          };
        }
    : { execution?: never }
  : unknown;
type Registration<O, Options> = O &
  DurableCatalog<O> &
  ExactKeys<O, Options> & {
    [K in keyof O as K extends 'limits' | 'execution' ? K : never]: ExactKeys<
      O[K],
      K extends 'limits' ? InvocationLimits : ExecutionConfig
    >;
  };

// Both entry points infer capabilities and ownership through the same two signatures.
export interface AgentFactory<Options, Scoped> {
  <const O extends Options | Scoped>(options: Registration<O, Options>): Registered<O>;
  <
    T extends ProtectedTools,
    P,
    const E extends ExecutionConfig | undefined = undefined,
    const O extends object = Record<never, never>,
  >(
    options: ProtectedOptions<Scoped, T, P> & {
      execution?: E;
    } & Registration<O, Options>,
  ): AuthenticatedAgent<P, E>;
}

export function agentFactory<Options, Scoped, Connection extends { budget?: unknown }>(
  connect: (config: Connection) => Runtime,
): AgentFactory<Options, Scoped> {
  // Admission verifies the scope and durable capabilities that narrow the shared runtime.
  return ((input: object) => registerAgent(input, connect)) as AgentFactory<Options, Scoped>;
}

function adapted(config: DirectModel | AdaptedModel<Runtime>): config is AdaptedModel<Runtime> {
  return (
    !!config.model &&
    typeof config.model === 'object' &&
    connectModel in config.model &&
    typeof config.model[connectModel] === 'function'
  );
}

type ModelFacts = Pick<DirectAssistantOptions, 'rates' | 'modelInputBytes'> &
  Pick<import('../conversation/store.js').AssistantStorage, 'modelHistory'>;
export type Definition<M, C, N extends string, Entry> = { model: M | (M & ModelFacts) } & (object extends C
  ? { tools?: Record<N, Entry> }
  : { tools: Record<N, Entry> });
export interface ModelOptions<C extends object, N extends string> {
  direct: Definition<Provider, C, N, DirectEntry<C>>;
  portable: Definition<Provider | AdapterModel, C, N, AgentOperation<C>>;
}
export type AgentOptions<C extends object = object, N extends string = string> = ModelOptions<C, N>[keyof ModelOptions<
  C,
  N
>];
const protectedSet = Symbol('authenticated tools');
export interface AuthorizedTools<T, P> {
  readonly [protectedSet]: { tools: T; principal: P };
}
export type AuthenticatedAgentOptions<T extends ProtectedTools, P> = {
  model: AgentOptions['model'];
  tools: AuthorizedTools<T, P>;
};
type Access = {
  auth: AgentAuth<never, object>;
  tools: object;
  plan?: PlanResolver;
  accounts: BudgetStore;
};
const sessions = new WeakMap<object, Access>();

/** Bind a tool set to its issuer. The handle exposes no individual operations. */
export function authorizedTools<T extends ProtectedTools, P>(
  auth: AgentAuth<P, ToolServices<NoInfer<T>>>,
  tools: T,
  plan?: PlanResolver,
): AuthorizedTools<T, P> {
  if (
    typeof auth?.session !== 'function' ||
    !tools ||
    typeof tools !== 'object' ||
    Array.isArray(tools) ||
    (plan !== undefined && typeof plan !== 'function')
  )
    throw new TypeError('Invalid authenticated tools');
  const snapshot = { ...tools };
  if (protectedSet in snapshot) throw new TypeError('Cannot rebind authenticated tools');
  toolAvailability(snapshot, true);
  const handle = Object.freeze({ [protectedSet]: true });
  sessions.set(handle, { auth, tools: snapshot, plan, accounts: memoryBudgetStore() });
  return handle as unknown as AuthorizedTools<T, P>;
}

type Entries<O> = O extends { tools: AuthorizedTools<infer T extends Catalog, unknown> }
  ? T
  : O extends { tools: infer T extends Catalog }
    ? T
    : Record<never, never>;
type Persistent<O, E extends ExecutionConfig | undefined> = O extends { tools: AuthorizedTools<unknown, infer P> }
  ? AuthenticatedAgent<P, E>
  : ScopedAgent<Entries<O> extends OwnedCatalog<infer C> ? C & Services<Entries<O>> : Services<Entries<O>>, E>;
export type ThreadStorage = Pick<import('../conversation/store.js').AssistantStorage, 'artifacts'> & {
  conversations: import('../conversation/thread-store.js').ThreadStore;
};
type LockedStorage = ThreadStorage & { conversations: Required<ThreadStorage['conversations']> };
type Delegates<O> = Entries<O>[keyof Entries<O>];
type HasWrite<O> = Extract<Delegates<O>, { readonly [delegated]: { action: string } }>;
type Threads<O> = {
  threads(storage: ThreadStorage): Persistent<O, undefined>;
  threads<const E extends ExecutionConfig>(
    storage: LockedStorage,
    execution: E &
      ExactKeys<E, ExecutionConfig> &
      ([Extract<Delegates<O>, { readonly [delegated]: true }>] extends [never]
        ? E extends { checkpoints: true }
          ? Entries<O> extends Record<string, DirectEntry<never>>
            ? unknown
            : never
          : unknown
        : never),
  ): Persistent<O, E>;
};
type Definitions<O> = O extends { tools: AuthorizedTools<unknown, infer P> } ? AuthenticatedAgent<P> : Registered<O>;
export type AgentOf<O> = ([HasWrite<O>] extends [never] ? Definitions<O> : object) &
  ([HasWrite<O>] extends [never]
    ? Threads<O>
    : {
        threads(storage: LockedStorage, execution: Approval): Persistent<O, Approval>;
      });
type MatchingNames<T> = {
  [K in keyof T]: T[K] extends { readonly [delegated]: { action: infer N } } ? ([N] extends [K] ? T[K] : never) : T[K];
};
type AnyDefinition = AgentOptions | AgentOptions<never> | AuthenticatedAgentOptions<ProtectedTools, unknown>;
export function createAgent<const O extends { model: AgentOptions['model']; tools?: object }>(
  input: O &
    (O extends { tools: object } ? (O extends AnyDefinition ? unknown : never) : unknown) &
    ExactKeys<O, { model: unknown; tools?: unknown }> &
    ([HasWrite<O>] extends [never]
      ? unknown
      : O extends { tools: AuthorizedTools<unknown, unknown> }
        ? unknown
        : { tools: MatchingNames<Entries<O>> }),
): AgentOf<O> {
  checkOrchestration(input);
  if ('provider' in input) throw new TypeError('Use createAgent({ model }) instead of provider');
  for (const key of registrationKeys)
    if (key !== 'model' && key !== 'tools' && key in input) throw new TypeError('Unsupported agent setting: ' + key);
  for (const key of Object.getOwnPropertyNames(input))
    if (key !== 'model' && key !== 'tools') throw new TypeError('Unsupported agent setting: ' + key);
  const { model, tools } = input;
  const access = tools && sessions.get(tools);
  if (tools && protectedSet in tools && !access) throw new TypeError('Invalid authenticated tools');
  checkPlacement(input, 'agent');
  const entries = access?.tools ?? (tools && !Array.isArray(tools) && typeof tools === 'object' ? { ...tools } : tools);
  const { rates, modelInputBytes, modelHistory } = model as ModelFacts;
  const options = {
    model,
    tools: entries,
    ...(access && { auth: access.auth }),
    ...(rates && { rates }),
    ...(modelInputBytes && { modelInputBytes }),
  };
  const accounts = access?.accounts ?? memoryBudgetStore();
  function connect(storage?: ThreadStorage, execution?: ExecutionConfig) {
    return registerAgent(
      { ...options, execution, storage: storage || modelHistory ? { ...storage, modelHistory } : undefined },
      connectModelRuntime,
      access?.plan,
      accounts,
    );
  }
  function threads(storage: ThreadStorage, execution?: ExecutionConfig) {
    if (storage && ('usage' in storage || 'modelHistory' in storage))
      throw new TypeError('Supply usage on the budget and model history on the connection');
    const checked = resolveStorage(storage);
    if (!checked.conversations) throw new TypeError('Expected conversation storage');
    return connect(checked as ThreadStorage, execution && snapshotOptions(execution, Object.keys(executionKeys)));
  }
  const durable = Object.values(entries ?? {}).some(
    t => t && typeof t === 'object' && delegated in t && t[delegated] !== true,
  );
  return Object.assign(durable ? {} : connect(), { threads }) as AgentOf<O>;
}

function connectModelRuntime(config: DirectModel | AdaptedModel<Runtime>) {
  if (adapted(config)) {
    const { model, ...settings } = config;
    return model[connectModel](settings);
  }
  const { model, ...settings } = config;
  if (!isDirect({ provider: model })) throw new TypeError('Expected a direct model or aiSdk(model)');
  return directAssistant({ ...settings, provider: model });
}

function registerAgent<Connection extends { budget?: unknown }>(
  input: object,
  connect: (config: Connection) => Runtime,
  plan?: PlanResolver,
  accounts?: BudgetStore,
) {
  const options = input as
    | InternalOptions
    | InternalOptions<never>
    | (OmitAuth<InternalOptions<never>> & { tools: ProtectedTools; auth: AgentAuth<unknown, object> });
  checkOrchestration(options);
  checkPlacement(options, 'agent');
  if ('onUsage' in options) throw new TypeError('Use turn.usage or the run.completed event');
  if ('interrupts' in options) throw new TypeError('Configure execution with agent.threads');
  if (options.memory !== undefined || options.threads !== undefined)
    throw new TypeError('Use agent.threads for history and context at run time');

  const snapshot = snapshotOptions(options, registrationKeys);
  const { auth, onEvent, limits, execution, ...config } = snapshot;
  if ('auth' in snapshot && typeof auth?.session !== 'function') throw new TypeError('Invalid agent auth');
  if (config.tools && typeof config.tools === 'object' && !Array.isArray(config.tools))
    config.tools = { ...config.tools };
  const ceilings = validateLimits(limits);
  const availableTools = toolAvailability(config.tools ?? {}, !!auth);
  if (config.storage !== undefined) config.storage = resolveStorage(config.storage);

  const { budget, storage } = config;
  if (budget && typeof budget === 'object') {
    checkLimitPlacement(budget, 'budget');
    if ('scope' in budget) throw new TypeError('Use budget.accountId');
  }
  const connection: { budget?: object } = config;
  if (budget && typeof budget === 'object' && !('reserve' in budget)) connection.budget = allowanceOptions(budget);
  const account = connection.budget;
  const runtime = connect(connection as Connection);
  const services = executionFor(
    execution,
    runtime,
    storage?.conversations && stateStore(storage.conversations),
    account,
  );
  if (services?.checkpoints && account && 'reserve' in account)
    throw new TypeError('Checkpoints require an identifiable token allowance');
  const tools = Object.values(config.tools ?? {});
  const delegates = tools.some(tool => delegated in tool);
  for (const tool of tools) {
    if (!(delegated in tool)) continue;
    if (tool[delegated] !== true) {
      if (!services?.interrupts || services.checkpoints)
        throw new TypeError('Delegated actions require interrupts only');
    } else if (execution) throw new TypeError('Delegation requires a non-durable parent');
  }
  const childAction =
    tools.length === 1 &&
    actionDefinition in tools[0] &&
    runtime.catalog.length === 1 &&
    resumable.has(runtime.catalog[0])
      ? runtime.catalog[0]
      : undefined;
  return bindAgent(runtime, {
    plan,
    accounts,
    managed: 'model' in config && adapted(config as DirectModel | AdaptedModel<Runtime>),
    reservationExecution:
      execution && services?.interrupts
        ? budget =>
            executionFor(execution, runtime, storage?.conversations && stateStore(storage.conversations), budget)!
        : undefined,
    delegates,
    childAction,
    eligible:
      !auth &&
      !storage &&
      !execution &&
      !account &&
      !delegates &&
      tools.length > 0 &&
      (!!childAction ||
        (tools.every(tool => readDefinition in tool) &&
          runtime.catalog.length === tools.length &&
          runtime.catalog.every(isRead))),
    requiresScope: !!storage?.conversations || (!!config.tools && needsOwner(config.tools)),

    storage,
    budget: account,
    onEvent,
    limits: ceilings,
    execution: services,
    auth,
    availableTools,
  });
}
