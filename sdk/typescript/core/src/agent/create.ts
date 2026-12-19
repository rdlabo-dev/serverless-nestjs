import { memoryBudgetStore } from '../usage/budget-store.js';
import { actionDefinition, chatTools, type ToolServices, type ToolOperation, type Tools } from '../tools/registry.js';
import { stateStore } from '../conversation/thread-store.js';
import type { ExecutionConfig } from '../types/approval.js';
import { executionFor } from './interrupt.js';
import { checkModelHistory, resolveStorage, type AssistantStorage } from '../conversation/store.js';
import { checkKeys } from './admission.js';
import { toolAvailability } from '../tools/access.js';
import { directAssistant, isDirect } from './direct.js';

import { bindAgent } from './conversation.js';
import type { ModelFacts, Runtime } from '../types/runtime.js';
import type { ScopedAgent, Agent } from '../types/agent.js';
import type { Provider } from './structured.js';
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
  portable: Definition<Provider | AdapterModel, C, N, ToolOperation<C>>;
}
/** Model and named tools shared across runs. Supply the caller's context and limits at run time. */
export type AgentOptions<C extends object = object, N extends string = string> = ModelOptions<C, N>[keyof ModelOptions<
  C,
  N
>];
type Entries<O> = O extends { tools: infer T extends Catalog } ? T : Record<never, never>;
type ThreadContext<O> = Services<Entries<O>>;
/** Conversation storage and optional attachment storage for an agent's threads. */
export type ThreadStorage = Pick<AssistantStorage, 'artifacts'> & {
  conversations: import('../conversation/thread-store.js').ThreadStore;
};
type LockedStorage = ThreadStorage & { conversations: Required<ThreadStorage['conversations']> };
type Action = { readonly [actionDefinition]: true };
// An index signature or a read/action union does not promise a concrete action.
// A successful attachment without checkpoints always requires one at runtime.
type ActionKeys<T> = {
  [K in keyof T]-?: K extends symbol
    ? never
    : Record<never, never> extends Pick<T, K>
      ? never
      : T[K] extends Action
        ? K
        : never;
}[keyof T];
type HasAction<T> = T extends Catalog
  ? Tools<Services<T>> extends T
    ? boolean
    : [ActionKeys<T>] extends [never]
      ? [Extract<T[keyof T], Action>] extends [never]
        ? false
        : boolean
      : true
  : false;
type Capabilities<O, E extends ExecutionConfig> =
  HasAction<Entries<O>> extends false
    ? E
    : E & {
        interrupts: E extends { requireApproval: true }
          ? true
          : 'checkpoints' extends keyof E
            ? HasAction<Entries<O>>
            : true;
      };
type Threads<O> = {
  /**
   * Attach a conversation store and require an owner scope for each thread.
   * @param storage - A thread store or a store with attachment storage.
   * @since 0.3.0
   */
  threads(storage: ThreadStorage): ScopedAgent<ThreadContext<O>, undefined>;
  /**
   * Use a store with exclusive locking to support action approvals or checkpoint recovery.
   * @param storage - A store that locks the conversation during each turn.
   * @param execution - Versioning, approval and checkpoint settings for durable actions.
   * @since 0.3.0
   */
  threads<const E extends ExecutionConfig>(
    storage: LockedStorage,
    execution: E &
      ExactKeys<E, ExecutionConfig> &
      (keyof Entries<O> extends never ? never : unknown) &
      (E extends { checkpoints: true }
        ? Entries<O> extends Record<string, ToolOperation<never>>
          ? unknown
          : never
        : unknown) &
      (HasAction<Entries<O>> extends false ? { checkpoints: true; requireApproval?: false } : unknown),
  ): ScopedAgent<ThreadContext<O>, Capabilities<O, E>>;
};
/**
 * Agent with the context requirements and thread capabilities inferred from its tool definitions.
 * @interface
 */
export type AgentOf<O> = Agent<ThreadContext<O>> & Threads<O>;
type AnyDefinition = AgentOptions | AgentOptions<never>;
/**
 * Connect a model to optional tools once, then reuse the agent with each caller's context.
 * @param input - The model and the named tools available to the agent.
 * @since 0.1.0
 */
export function createAgent<const O extends { model: AgentOptions['model']; tools?: object }>(
  input: O &
    (object extends O['tools'] ? unknown : O extends AnyDefinition ? unknown : never) &
    ExactKeys<O, { model: unknown; tools?: unknown }>,
): AgentOf<O> {
  checkKeys(input, ['model', 'tools'], 'agent (model, tools)');
  const { model, tools } = input;

  const entries = tools === undefined ? undefined : chatTools(tools as Record<string, ToolOperation<object>>);
  const { rates, modelInputBytes, modelHistory } = model as ModelFacts;
  checkModelHistory(modelHistory, 'model.modelHistory');
  const settings = { tools: entries, rates, modelInputBytes, modelHistory } as AdapterSettings;
  const availableTools = toolAvailability(entries ?? {});
  const runtime = connect(model, settings);
  const accounts = memoryBudgetStore();
  function threads(storage: ThreadStorage, execution?: ExecutionConfig) {
    checkKeys(storage, ['conversations', 'artifacts'], 'thread storage');
    const checked = resolveStorage(storage);
    if (!checked.conversations) throw new TypeError('Expected conversation storage');
    if (execution && 'interrupts' in execution) throw new TypeError('Interrupts are derived from portable actions');
    return attach(checked, execution);
  }
  function attach(storage?: AssistantStorage, execution?: ExecutionConfig) {
    const store = storage?.conversations && stateStore(storage.conversations);
    const services = executionFor(execution, runtime, store);
    return bindAgent(runtime, {
      accounts,
      storage,
      execution: services,
      availableTools,
    });
  }
  return Object.assign(attach(), { threads }) as unknown as AgentOf<O>;
}

function connect(model: AgentOptions['model'], settings: AdapterSettings) {
  if (model && typeof model === 'object' && connectModel in model && typeof model[connectModel] === 'function')
    return (model as AdapterModel<Runtime>)[connectModel](settings);
  const direct = { ...settings, provider: model };
  if (!isDirect(direct)) throw new TypeError('Expected a direct model or aiSdk(model)');
  return directAssistant(direct);
}
