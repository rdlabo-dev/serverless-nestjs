import { stateStore } from '../conversation/thread-store.js';
import { requiresOwner, type OwnedCatalog } from '../tools/collection.js';
import type { ConversationInput } from '../request/transcript.js';
import { bindRequestAgent, type RequestAgentOptions } from '../request/register.js';
import type { RequestAgent } from '../request/handler.js';
import type { RequestTool } from '../tools/policies.js';
import type { z } from 'zod';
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
      { execution: ExecutionConfig; tools: Record<string, DirectEntry<C>> } | { execution: Approval; tools: object }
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
type Services<T extends Catalog> = ToolServices<Record<string, Extract<T[keyof T], ToolOperation<never>>>>;
type ProtectedTools = Record<string, ToolOperation<never, true>>;
export type AuthenticatedAgentOptions<T extends ProtectedTools, P> = OmitAuth<AgentOptions<never>> & {
  tools: T;
  auth: AgentAuth<P, ToolServices<NoInfer<T>>>;
};
type OmitAuth<T> = T extends unknown ? Omit<T, 'auth' | 'tools'> : never;
// TypeScript cannot infer trailing type arguments after an explicit context.
type ExplicitOptions<C extends object, N extends string, E extends ExecutionConfig> = AgentOptions<C, N> & {
  tools: Record<N, unknown>;
  execution: E;
};
type Both = ExecutionConfig & { interrupts: true; checkpoints: true };
type Approval = ExecutionConfig & { interrupts: true; checkpoints?: false };
type Recovery = ExecutionConfig & { checkpoints: true; interrupts?: false };
// Contextually type prepare(input, question) even when the transcript arrives via an object spread.
export function createAgent<
  I extends object,
  C extends object,
  R extends object = import('../tools/controls.js').Step,
  Facts extends object = object,
  Scope = string,
  T extends Record<string, RequestTool<C, R>> = Record<string, RequestTool<C, R>>,
  Fields extends z.ZodRawShape = {},
  Q extends ConversationInput = ConversationInput,
>(
  options: Extract<RequestAgentOptions<I, C, R, Facts, Scope, T, Fields, Q>, { transcript: object }>,
): RequestAgent<I, R, Facts>;
export function createAgent<
  I extends object,
  C extends object,
  R extends object = import('../tools/controls.js').Step,
  Facts extends object = object,
  Scope = string,
  T extends Record<string, RequestTool<C, R>> = Record<string, RequestTool<C, R>>,
  Fields extends z.ZodRawShape = {},
  Q extends ConversationInput = ConversationInput,
>(options: RequestAgentOptions<I, C, R, Facts, Scope, T, Fields, Q>): RequestAgent<I, R, Facts>;
/** Register the provider and tools once. Supply user services and permissions on each run. */
export function createAgent<T extends Catalog, C extends object>(
  options: AgentOptions<never> & { execution?: never; tools: T & OwnedCatalog<C> },
): ScopedAgent<C & Services<T>, string, undefined>;
export function createAgent<C extends object, Name extends string = string>(
  options: AgentOptions<C, Name> & { execution?: never; tools: OwnedCatalog<C> & Record<Name, unknown> },
): ScopedAgent<C, Name, undefined>;
export function createAgent<Name extends string>(
  options: AgentOptions & LocalHistory & { execution?: never; tools: Record<Name, unknown> },
): Agent<object, Name>;
export function createAgent<T extends Catalog, const E extends ExecutionConfig>(
  options: AgentOptions<never> & { tools: T; execution: E },
): ScopedAgent<Services<T>, keyof T & string, E>;
export function createAgent<T extends Catalog>(
  options: AgentOptions<never> & LocalHistory & { tools: T; execution?: never },
): Extract<T[keyof T], { readonly [requiresOwner]: true }> extends never
  ? Agent<Services<T>, keyof T & string>
  : ScopedAgent<Services<T>, keyof T & string, undefined>;
export function createAgent(options: AgentOptions & LocalHistory & { execution?: never }): Agent;
export function createAgent<T extends Catalog>(
  options: AgentOptions<never> & { tools: T; execution?: never },
): ScopedAgent<Services<T>, keyof T & string, undefined>;
export function createAgent(options: AgentOptions & { execution?: never }): ScopedAgent<object, string, undefined>;
export function createAgent<C extends object, Name extends string = string>(
  options: ExplicitOptions<C, Name, Both>,
): ScopedAgent<C, Name, Both>;
export function createAgent<C extends object, Name extends string = string>(
  options: ExplicitOptions<C, Name, Approval>,
): ScopedAgent<C, Name, Approval>;
export function createAgent<C extends object, Name extends string = string>(
  options: ExplicitOptions<C, Name, Recovery>,
): ScopedAgent<C, Name, Recovery>;
export function createAgent<C extends object, Name extends string = string>(
  options: ExplicitOptions<C, Name, ExecutionConfig>,
): ScopedAgent<C, Name, ExecutionConfig>;
export function createAgent<C extends object, Name extends string = string>(
  options: AgentOptions<C, Name> & LocalHistory & { tools: Record<Name, unknown>; execution?: never },
): C extends { readonly [requiresOwner]: true } ? ScopedAgent<C, Name, undefined> : Agent<C, Name>;
export function createAgent<C extends object, Name extends string = string>(
  options: AgentOptions<C, Name> & { tools: Record<Name, unknown>; execution?: never },
): ScopedAgent<C, Name, undefined>;
export function createAgent<T extends ProtectedTools, P, const E extends ExecutionConfig | undefined = undefined>(
  options: AuthenticatedAgentOptions<T, P> & { execution?: E },
): AuthenticatedAgent<P, E>;
// A forwarded configuration may enable persistence. Require a scope until narrowed.
export function createAgent<C extends object = object, Name extends string = string>(
  options: AgentOptions<C, Name>,
): ScopedAgent<C, Name, ExecutionConfig>;
export function createAgent(options: object): unknown {
  if ('prepare' in options && 'schema' in options)
    return bindRequestAgent(options as RequestAgentOptions<object, object, object>);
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
