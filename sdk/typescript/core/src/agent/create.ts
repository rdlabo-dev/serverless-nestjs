import { memoryBudgetStore } from '../usage/budget-store.js';
import { isRead } from '../tools/reads.js';
import { delegated, type ActionAgent, type ReadAgent } from './delegation.js';
import { resumable } from '../tools/confirmation.js';
import { actionDefinition, type PortableAction, readDefinition, type PortableRead } from '../tools/registry.js';
import { stateStore } from '../conversation/thread-store.js';
import { needsOwner, requiresOwner, type OwnedCatalog } from '../tools/collection.js';
import type { ExecutionConfig } from '../types/approval.js';
import { executionFor, executionKeys } from './interrupt.js';
import { resolveStorage, type AssistantStorage } from '../conversation/store.js';
import { checkKeys, snapshotOptions } from './admission.js';
import { toolAvailability } from '../tools/access.js';
import type { ToolServices, AgentOperation } from '../tools/registry.js';
import { directAssistant, isDirect, type DirectAssistantOptions, type DirectEntry } from './direct.js';

import { bindAgent } from './conversation.js';
import type { Runtime } from '../types/runtime.js';
import type { ScopedAgent, Agent } from '../types/agent.js';
import type { StructuredPreset as Provider } from './structured.js';
export type { Provider };
type Approval = ExecutionConfig & { checkpoints?: never };
type DirectModel = Omit<DirectAssistantOptions, 'provider' | 'models'> & { model: Provider };
// The adapter carries its runtime so the root never loads optional peers.
export const connectModel = Symbol('connectModel');
export type AdapterSettings = Pick<DirectAssistantOptions, 'rates' | 'modelInputBytes'> & {
  tools?: Record<string, AgentOperation<object>>;
  storage?: Pick<AssistantStorage, 'modelHistory'>;
};
export interface AdapterModel<R = unknown> {
  [connectModel](settings: AdapterSettings): R;
}
type AdaptedModel<R = unknown> = AdapterSettings & {
  model: AdapterModel<R>;
};
type Catalog = Record<string, object>;
type PortableEntry<T extends Catalog> = Extract<T[keyof T], AgentOperation<never>>;
type Services<T extends Catalog> = [PortableEntry<T>] extends [never]
  ? object
  : ToolServices<Record<string, PortableEntry<T>>>;

type SingleName<N extends string, All = N> = N extends unknown
  ? [All] extends [N]
    ? string extends N
      ? false
      : true
    : false
  : never;
// Only stateless children with public reads or a single named action may be delegated.
type LocalAgent<T extends Catalog, N extends string = keyof T & string> = [keyof T] extends [never]
  ? Agent
  : T extends Record<string, PortableRead<object, unknown>>
    ? ReadAgent
    : T extends Record<string, PortableAction<object>>
      ? SingleName<N> extends true
        ? ActionAgent<N>
        : Agent<Services<T>>
      : Agent<Services<T>>;
type CatalogAgent<T extends Catalog> =
  T extends OwnedCatalog<infer C>
    ? ScopedAgent<C & Services<T>, undefined>
    : Extract<T[keyof T], { readonly [requiresOwner]: true }> extends never
      ? LocalAgent<T>
      : ScopedAgent<Services<T>, undefined>;

type Keys<T> = T extends unknown ? keyof T : never;
type ExactKeys<T, Shape> = Record<Exclude<Keys<T>, Keys<Shape>>, never>;
function adapted(config: DirectModel | AdaptedModel<Runtime>): config is AdaptedModel<Runtime> {
  return (
    !!config.model &&
    typeof config.model === 'object' &&
    connectModel in config.model &&
    typeof config.model[connectModel] === 'function'
  );
}

type ModelFacts = Pick<DirectAssistantOptions, 'rates' | 'modelInputBytes'> & Pick<AssistantStorage, 'modelHistory'>;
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
type Entries<O> = O extends { tools: infer T extends Catalog } ? T : Record<never, never>;
type ThreadContext<O> = Entries<O> extends OwnedCatalog<infer C> ? C & Services<Entries<O>> : Services<Entries<O>>;
export type ThreadStorage = Pick<AssistantStorage, 'artifacts'> & {
  conversations: import('../conversation/thread-store.js').ThreadStore;
};
type LockedStorage = ThreadStorage & { conversations: Required<ThreadStorage['conversations']> };
type Delegates<O> = Entries<O>[keyof Entries<O>];
type HasWrite<O> = Extract<Delegates<O>, { readonly [delegated]: { action: string } }>;
type Action<O> = Extract<Delegates<O>, { readonly [actionDefinition]: true }>;
type Threads<O> = {
  threads(storage: ThreadStorage): ScopedAgent<ThreadContext<O>, undefined>;
  threads<const E extends ExecutionConfig>(
    storage: LockedStorage,
    execution: E &
      ExactKeys<E, ExecutionConfig> &
      ([Extract<Delegates<O>, { readonly [delegated]: true }>] extends [never]
        ? E extends { checkpoints: true }
          ? Entries<O> extends Record<string, DirectEntry<never>>
            ? unknown
            : never
          : [Action<O>] extends [never]
            ? never
            : unknown
        : never),
  ): ScopedAgent<ThreadContext<O>, [Action<O>] extends [never] ? E : E & { interrupts: true }>;
};
export type AgentOf<O> = ([HasWrite<O>] extends [never] ? CatalogAgent<Entries<O>> : object) &
  ([HasWrite<O>] extends [never]
    ? Threads<O>
    : {
        threads(
          storage: LockedStorage,
          execution: Approval,
        ): ScopedAgent<ThreadContext<O>, Approval & { interrupts: true }>;
      });
type MatchingNames<T> = {
  [K in keyof T]: T[K] extends { readonly [delegated]: { action: infer N } } ? ([N] extends [K] ? T[K] : never) : T[K];
};
type AnyDefinition = AgentOptions | AgentOptions<never>;
export function createAgent<const O extends { model: AgentOptions['model']; tools?: object }>(
  input: O &
    (O extends { tools: object } ? (O extends AnyDefinition ? unknown : never) : unknown) &
    ExactKeys<O, { model: unknown; tools?: unknown }> &
    ([HasWrite<O>] extends [never] ? unknown : { tools: MatchingNames<Entries<O>> }),
): AgentOf<O> {
  checkKeys(input, ['model', 'tools'], 'agent (model, tools)');
  const { model, tools } = input;

  const entries = tools && !Array.isArray(tools) && typeof tools === 'object' ? { ...tools } : tools;
  const { rates, modelInputBytes, modelHistory } = model as ModelFacts;
  const config = {
    model,
    tools: entries,
    ...(rates && { rates }),
    ...(modelInputBytes && { modelInputBytes }),
    storage: modelHistory ? resolveStorage({ modelHistory }) : undefined,
  } as DirectModel | AdaptedModel<Runtime>;
  const availableTools = toolAvailability(entries ?? {});
  const { runtime, managed } = connectModelRuntime(config);
  const accounts = memoryBudgetStore();
  const operations = Object.values((entries ?? {}) as Catalog);
  const delegates = operations.some(tool => delegated in tool);
  function threads(storage: ThreadStorage, execution?: ExecutionConfig) {
    if (storage && ('usage' in storage || 'modelHistory' in storage))
      throw new TypeError('Supply usage on the budget and model history on the connection');
    const checked = resolveStorage(storage);
    if (!checked.conversations) throw new TypeError('Expected conversation storage');
    if (execution && 'interrupts' in execution) throw new TypeError('Interrupts are derived from portable actions');
    return attach(checked, execution && snapshotOptions(execution, Object.keys(executionKeys)));
  }
  function attach(storage: AssistantStorage | undefined = config.storage, execution?: ExecutionConfig) {
    const store = storage?.conversations && stateStore(storage.conversations);
    const services = executionFor(execution, runtime, store);
    for (const tool of operations) {
      if (!(delegated in tool)) continue;
      if (tool[delegated] !== true) {
        if (!services?.interrupts || services.checkpoints)
          throw new TypeError('Delegated actions require interrupts only');
      } else if (execution) throw new TypeError('Delegation requires a non-durable parent');
    }
    const childAction =
      operations.length === 1 &&
      actionDefinition in operations[0] &&
      runtime.catalog.length === 1 &&
      resumable.has(runtime.catalog[0])
        ? runtime.catalog[0]
        : undefined;
    return bindAgent(runtime, {
      accounts,
      managed,
      reservationExecution:
        execution && services?.interrupts ? budget => executionFor(execution, runtime, store, budget)! : undefined,
      delegates,
      childAction,
      eligible:
        !storage &&
        !execution &&
        !delegates &&
        operations.length > 0 &&
        (!!childAction ||
          (operations.every(tool => readDefinition in tool) &&
            runtime.catalog.length === operations.length &&
            runtime.catalog.every(isRead))),
      requiresScope: !!storage?.conversations || (!!entries && needsOwner(entries)),
      storage,
      execution: services,
      availableTools,
    });
  }
  const durable = operations.some(t => delegated in t && t[delegated] !== true);
  return Object.assign(durable ? {} : attach(), { threads }) as AgentOf<O>;
}

function connectModelRuntime(config: DirectModel | AdaptedModel<Runtime>) {
  if (adapted(config)) {
    const { model, ...settings } = config;
    return { runtime: model[connectModel](settings), managed: true };
  }
  const { model, ...settings } = config;
  if (!isDirect({ provider: model })) throw new TypeError('Expected a direct model or aiSdk(model)');
  return { runtime: directAssistant({ ...settings, provider: model }), managed: false };
}
