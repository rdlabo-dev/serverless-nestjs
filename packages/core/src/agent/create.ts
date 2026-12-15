import { stateStore } from '../conversation/thread-store.js';
import { requiresOwner, type OwnedCatalog } from '../tools/collection.js';
import type { ManagedEntry } from '../providers/ai-sdk/registry.js';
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
import { snapshotOptions } from './admission.js';
import { agentPermissions, type PortableTools, type ToolServices, type ToolOperation } from '../tools/registry.js';
import { directAssistant, isDirect, type DirectAssistantOptions, type DirectEntry } from './direct.js';
import { managedRuntime, type AssistantOptions } from './managed.js';
import type { AgentAuth } from './authorization.js';
import { bindAgent } from './conversation.js';
import type { ScopedAgent, Agent, AuthenticatedAgent } from './contracts.js';
import { checkPlacement, allowanceOptions, type BudgetOptions } from './request.js';
import type { TokenAllowance } from '../usage/budget.js';

// A standalone Provider supplies its own model tiers. Custom connections
// without tiers still require a models map through AssistantOptions.
export type Provider =
  Extract<NonNullable<AssistantOptions['provider']>, { models: object }> | DirectAssistantOptions['provider'];
type PresetConnection = Omit<DirectAssistantOptions, 'provider' | 'models' | 'tools' | 'budget'> & {
  provider: Provider;
  models?: never;
  tools?: Record<string, ToolOperation<object, false>>;
  budget?: TokenAllowance;
};
type Connection = AssistantOptions | DirectAssistantOptions | PresetConnection;
type Durability<C extends object> =
  | { execution?: never }
  | ({
      storage: import('../conversation/store.js').AssistantStorage & {
        conversations: Required<import('../conversation/thread-store.js').ThreadStore>;
      };
    } & (
      | { execution: ExecutionConfig; budget?: BudgetOptions & { reserve?: never }; tools: Record<string, DirectEntry<C>> }
      | { execution: Approval; tools: object }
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
type Config<O, C extends object, N extends string> = O extends Connection
  ? NoTopLevelLimits &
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
        auth?: never;
        principal?: never;
        permissions?: never;
        scope?: never;
        signal?: never;
        threadId?: never;
        allowedTools?: never;
        memory?: never;
        context?: never;
        threads?: never;
        budget?: BudgetOptions | (Exclude<O['budget'], TokenAllowance> & ReservationLimits);
      } & Durability<C> &
      (object extends C
        ? Pick<O, 'tools'>
        : { tools: Record<N, O extends AssistantOptions ? ManagedEntry<C> : DirectEntry<C>> })
  : never;
export type AgentOptions<C extends object = object, Name extends string = string> = Config<Connection, C, Name>;

// Only the built-in, agent-local history supports anonymous conversations.
type LocalHistory = { storage?: { conversations?: never } & import('../conversation/store.js').AssistantStorage };
type Catalog = Record<string, ManagedEntry<never> | DirectEntry<never>>;
type PortableEntry<T extends Catalog> = Extract<T[keyof T], ToolOperation<never>>;
type Services<T extends Catalog> = [PortableEntry<T>] extends [never]
  ? object
  : ToolServices<Record<string, PortableEntry<T>>>;
type ProtectedTools = Record<string, ToolOperation<never, true>>;
export type AuthenticatedAgentOptions<T extends ProtectedTools, P> = OmitAuth<AgentOptions<never>> & {
  tools: T;
  auth: AgentAuth<P, ToolServices<NoInfer<T>>>;
};
type OmitAuth<T> = T extends unknown ? Omit<T, 'auth' | 'tools'> : never;
// Explicit context overloads must never serve as a fallback for invalid inferred settings.
type ExplicitOptions<C extends object, N extends string> = [C] extends [never] ? never : AgentOptions<NoInfer<C>, N>;
type Explicit<C extends object, N extends string, E extends ExecutionConfig> =
  ExplicitOptions<C, N> & { tools: Record<N, unknown>; execution: E };
type Both = ExecutionConfig & { interrupts: true; checkpoints: true };
type Recovery = ExecutionConfig & { checkpoints: true; interrupts?: false };
type Approval = ExecutionConfig & { interrupts: true; checkpoints?: false };
type Local<O> = O extends { execution: ExecutionConfig } ? false
  : 'storage' extends keyof O ? O extends LocalHistory ? true : false : true;
type ModeOf<O> = O extends { execution: infer E extends ExecutionConfig } ? E : undefined;
type CatalogAgent<O, T extends Catalog, C extends object = Services<T>> =
  Local<O> extends true
    ? Extract<T[keyof T], { readonly [requiresOwner]: true }> extends never
      ? Agent<C, keyof T & string>
      : ScopedAgent<C, keyof T & string, undefined>
    : ScopedAgent<C, keyof T & string, ModeOf<O>>;

/** Infer the run contract from a concrete registration, including its authenticated principal. */
export type AgentOf<O> = O extends { auth: AgentAuth<infer P, object> }
  ? AuthenticatedAgent<P, ModeOf<O>>
  : O extends { tools: infer T extends Catalog }
    ? T extends OwnedCatalog<infer C> ? ScopedAgent<C & Services<T>, string, ModeOf<O>> : CatalogAgent<O, T>
    : Local<O> extends true ? Agent : ScopedAgent<object, string, ModeOf<O>>;

type Keys<T> = T extends unknown ? keyof T : never;
type ExactKeys<T, Shape> = Record<Exclude<Keys<T>, Keys<Shape>>, never>;
type Registration<O> = O & ExactKeys<O, AgentOptions> & {
  [K in keyof O as K extends 'limits' | 'execution' ? K : never]:
    ExactKeys<O[K], K extends 'limits' ? InvocationLimits : ExecutionConfig>;
};

export function createAgent<const O extends AgentOptions>(options: Registration<O>): AgentOf<O>;
export function createAgent<const O extends AgentOptions<never>>(options: Registration<O>): AgentOf<O>;
export function createAgent<
  T extends ProtectedTools,
  P,
  const E extends ExecutionConfig | undefined = undefined,
  const O extends object = {},
>(
  options: AuthenticatedAgentOptions<T, P> & { execution?: E } & Registration<O>,
): AuthenticatedAgent<P, E>;
// With an explicit context TypeScript cannot infer later type arguments.
export function createAgent<C extends object = never, N extends string = string>(
  options: Explicit<NoInfer<C>, N, Both>,
): ScopedAgent<C, N, Both>;
export function createAgent<C extends object = never, N extends string = string>(
  options: Explicit<NoInfer<C>, N, Approval>,
): ScopedAgent<C, N, Approval>;
export function createAgent<C extends object = never, N extends string = string>(
  options: Explicit<NoInfer<C>, N, Recovery>,
): ScopedAgent<C, N, Recovery>;
export function createAgent<C extends object = never, Name extends string = string>(
  options: ExplicitOptions<NoInfer<C>, Name> & LocalHistory & { tools: Record<Name, unknown>; execution?: never },
): C extends { readonly [requiresOwner]: true } ? ScopedAgent<C, Name, undefined> : Agent<C, Name>;
export function createAgent<C extends object = never, Name extends string = string>(
  options: ExplicitOptions<NoInfer<C>, Name> & { execution?: never },
): ScopedAgent<C, Name, undefined>;
export function createAgent<C extends object = never, Name extends string = string>(
  options: ExplicitOptions<NoInfer<C>, Name>,
): ScopedAgent<C, Name, ExecutionConfig>;
export function createAgent(options: object): unknown {
  return registerAgent(options as AgentOptions);
}

function registerAgent(
  options:
    | AgentOptions
    | AgentOptions<never>
    | (OmitAuth<AgentOptions<never>> & { tools: PortableTools; auth: AgentAuth<unknown, object> }),
): unknown {
  checkPlacement(options, 'agent');
  if ('onUsage' in options) throw new TypeError('Use turn.usage or the turn.completed event');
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
  const select = agentPermissions(config.tools ?? {}, !!auth, auth?.isPermission?.bind(auth));
  if (config.storage !== undefined) config.storage = resolveStorage(config.storage);
  checkModelHistory(config.modelHistory, 'modelHistory');
  const { budget, storage } = config;
  if (budget && typeof budget === 'object') {
    checkLimitPlacement(budget, 'budget');
    if ('scope' in budget) throw new TypeError('Use budget.accountId');
  }
  const connection = config as AssistantOptions | DirectAssistantOptions;
  if (budget && typeof budget === 'object' && !('reserve' in budget)) connection.budget = allowanceOptions(budget);
  const account = connection.budget;
  const runtime = isDirect(connection) ? directAssistant(connection) : managedRuntime(connection);
  const services = executionFor(execution, runtime, storage?.conversations && stateStore(storage.conversations));
  if (services?.checkpoints && account && 'reserve' in account)
    throw new TypeError('Checkpoints require an identifiable token allowance');
  return bindAgent(runtime, {
    requiresScope:
      !!storage?.conversations ||
      (!!config.tools && requiresOwner in config.tools) ||
      Object.values(config.tools ?? {}).some(
        (tool) => tool && typeof tool === 'object' && requiresOwner in tool,
      ),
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
