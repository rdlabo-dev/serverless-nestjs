import { memoryBudgetStore } from '../usage/budget-store.js';
import { actionDefinition, type ToolServices, type ToolOperation } from '../tools/registry.js';
import { stateStore } from '../conversation/thread-store.js';
import type { ExecutionConfig } from '../types/approval.js';
import { executionFor, executionKeys } from './interrupt.js';
import { checkModelHistory, resolveStorage, type AssistantStorage } from '../conversation/store.js';
import { checkKeys, snapshotOptions } from './admission.js';
import { toolAvailability } from '../tools/access.js';
import { directAssistant, isDirect, type ModelFacts, type DirectEntry } from './direct.js';

import { bindAgent } from './conversation.js';
import type { Runtime } from '../types/runtime.js';
import type { ScopedAgent, Agent } from '../types/agent.js';
import type { StructuredPreset as Provider } from './structured.js';
export type { Provider };
// The adapter carries its runtime so the root never loads optional peers.
export const connectModel = Symbol('connectModel');
export type AdapterSettings = ModelFacts & { tools?: Record<string, ToolOperation<object>> };
export interface AdapterModel<R = unknown> {
  [connectModel](settings: AdapterSettings): R;
}
type Catalog = Record<string, object>;
type PortableEntry<T extends Catalog> = Extract<T[keyof T], ToolOperation<never>>;
type Services<T extends Catalog> = [PortableEntry<T>] extends [never]
  ? object
  : ToolServices<Record<string, PortableEntry<T>>>;

type Keys<T> = T extends unknown ? keyof T : never;
type ExactKeys<T, Shape> = Record<Exclude<Keys<T>, Keys<Shape>>, never>;
export type Definition<M, C, N extends string, Entry> = { model: M | (M & ModelFacts) } & (object extends C
  ? { tools?: Record<N, Entry> }
  : { tools: Record<N, Entry> });
export interface ModelOptions<C extends object, N extends string> {
  direct: Definition<Provider, C, N, DirectEntry<C>>;
  portable: Definition<Provider | AdapterModel, C, N, ToolOperation<C>>;
}
export type AgentOptions<C extends object = object, N extends string = string> = ModelOptions<C, N>[keyof ModelOptions<
  C,
  N
>];
type Entries<O> = O extends { tools: infer T extends Catalog } ? T : Record<never, never>;
type ThreadContext<O> = Services<Entries<O>>;
export type ThreadStorage = Pick<AssistantStorage, 'artifacts'> & {
  conversations: import('../conversation/thread-store.js').ThreadStore;
};
type LockedStorage = ThreadStorage & { conversations: Required<ThreadStorage['conversations']> };
type Action<O> = Extract<Entries<O>[keyof Entries<O>], { readonly [actionDefinition]: true }>;
type Threads<O> = {
  threads(storage: ThreadStorage): ScopedAgent<ThreadContext<O>, undefined>;
  threads<const E extends ExecutionConfig>(
    storage: LockedStorage,
    execution: E &
      ExactKeys<E, ExecutionConfig> &
      (keyof Entries<O> extends never ? never : unknown) &
      (E extends { checkpoints: true }
        ? Entries<O> extends Record<string, DirectEntry<never>>
          ? unknown
          : never
        : unknown) &
      ([Action<O>] extends [never] ? { checkpoints: true; requireApproval?: false } : unknown),
  ): ScopedAgent<ThreadContext<O>, [Action<O>] extends [never] ? E : E & { interrupts: true }>;
};
export type AgentOf<O> = Agent<ThreadContext<O>> & Threads<O>;
type AnyDefinition = AgentOptions | AgentOptions<never>;
export function createAgent<const O extends { model: AgentOptions['model']; tools?: object }>(
  input: O &
    (O extends { tools: object } ? (O extends AnyDefinition ? unknown : never) : unknown) &
    ExactKeys<O, { model: unknown; tools?: unknown }>,
): AgentOf<O> {
  checkKeys(input, ['model', 'tools'], 'agent (model, tools)');
  const { model, tools } = input;

  const entries = tools && !Array.isArray(tools) && typeof tools === 'object' ? { ...tools } : tools;
  const { rates, modelInputBytes, modelHistory } = model as ModelFacts;
  checkModelHistory(modelHistory, 'model.modelHistory');
  const settings = { tools: entries, rates, modelInputBytes, modelHistory } as AdapterSettings;
  const availableTools = toolAvailability(entries ?? {});
  const { runtime, managed } = connect(model, settings);
  const accounts = memoryBudgetStore();
  function threads(storage: ThreadStorage, execution?: ExecutionConfig) {
    checkKeys(storage, ['conversations', 'artifacts'], 'thread storage');
    const checked = resolveStorage(storage);
    if (!checked.conversations) throw new TypeError('Expected conversation storage');
    if (execution && 'interrupts' in execution) throw new TypeError('Interrupts are derived from portable actions');
    return attach(checked, execution && snapshotOptions(execution, Object.keys(executionKeys)));
  }
  function attach(storage?: AssistantStorage, execution?: ExecutionConfig) {
    const store = storage?.conversations && stateStore(storage.conversations);
    const services = executionFor(execution, runtime, store);
    return bindAgent(runtime, {
      accounts,
      managed,
      reservationExecution:
        execution && services?.interrupts ? budget => executionFor(execution, runtime, store, budget)! : undefined,
      storage,
      execution: services,
      availableTools,
    });
  }
  return Object.assign(attach(), { threads }) as unknown as AgentOf<O>;
}

function connect(model: AgentOptions['model'], settings: AdapterSettings) {
  if (model && typeof model === 'object' && connectModel in model && typeof model[connectModel] === 'function')
    return { runtime: (model as AdapterModel<Runtime>)[connectModel](settings), managed: true };
  const direct = { ...settings, provider: model };
  if (!isDirect(direct)) throw new TypeError('Expected a direct model or aiSdk(model)');
  return { runtime: directAssistant(direct), managed: false };
}
