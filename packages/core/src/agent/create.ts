import type { PortableTools, ToolServices, ToolOperation } from '../tools/registry.js';
import { directAssistant, isDirect, sharedSettings, type DirectAssistantOptions } from './direct.js';
import { managedRuntime, type AssistantOptions } from './managed.js';
import { bindAgent, type Agent } from './conversation.js';
import { checkPlacement, allowanceOptions, type BudgetOptions } from './request.js';
import type { TokenAllowance } from '../usage/budget.js';

// A standalone Provider supplies its own model tiers. Custom connections
// without tiers still require a models map through AssistantOptions.
export type Provider =
  Extract<NonNullable<AssistantOptions['provider']>, { models: object }> | DirectAssistantOptions['provider'];
type PresetConnection = Omit<DirectAssistantOptions, 'provider' | 'models' | 'tools' | 'budget'> & {
  provider: Provider;
  models?: never;
  tools?: Record<string, ToolOperation>;
  budget?: TokenAllowance;
};
type Connection = AssistantOptions | DirectAssistantOptions | PresetConnection;
type Config<O, C extends object, N extends string> = O extends Connection
  ? Omit<O, 'tools' | 'context' | 'memory' | 'threads' | 'budget'> & {
      scope?: never;
      signal?: never;
      threadId?: never;
      allowedTools?: never;
      memory?: never;
      context?: never;
      threads?: never;
      budget?: BudgetOptions | Exclude<O['budget'], TokenAllowance>;
    } & (object extends C ? Pick<O, 'tools'> : { tools: Record<N, ToolOperation<C>> })
  : never;
export type AgentOptions<C extends object = object, Name extends string = string> = Config<Connection, C, Name>;

// Snapshot once before either transport destructures options. Include class
// accessors for supported settings and preserve unknown own fields for validation.
const registrationKeys = [
  ...sharedSettings,
  'provider',
  'models',
  'tools',
  'jev',
  'system',
  'contextBytes',
  'recentCount',
  'recall',
  'onUsage',
  'sdkTools',
  'model',
  'routing',
  'infer',
] as const;
function registration(options: AgentOptions | AgentOptions<never>) {
  const snapshot = { ...options };
  for (const key of registrationKeys) {
    if (!Object.hasOwn(snapshot, key) && key in options) Reflect.set(snapshot, key, Reflect.get(options, key));
  }
  return snapshot;
}

/** Register the provider and tools once. Supply user services and permissions on each run. */
export function createAgent<Name extends string>(
  options: AgentOptions & { tools: Record<Name, unknown> },
): Agent<object, Name>;
export function createAgent<T extends PortableTools>(
  options: AgentOptions<never> & { tools: T },
): Agent<ToolServices<T>, keyof T & string>;
export function createAgent(options: AgentOptions): Agent;
export function createAgent<C extends object, Name extends string = string>(
  options: AgentOptions<C, Name> & { tools: Record<Name, ToolOperation<C>> },
): Agent<C, Name>;
export function createAgent(options: AgentOptions | AgentOptions<never>): Agent | Agent<never> {
  checkPlacement(options, 'agent');
  if (options.memory !== undefined || options.threads !== undefined)
    throw new TypeError('Use storage.conversations at startup and context at run time');
  if (options.prepare !== undefined || options.reply !== undefined || options.presentation !== undefined)
    throw new TypeError('Use createScreenAgent for screen policies and a request schema');
  const config = registration(options);
  const { budget, storage } = config;
  if (budget && typeof budget === 'object' && 'scope' in budget) throw new TypeError('Use budget.accountId');
  const connection = config as AssistantOptions | DirectAssistantOptions;
  if (budget && typeof budget === 'object' && !('reserve' in budget)) connection.budget = allowanceOptions(budget);
  return bindAgent(isDirect(connection) ? directAssistant(connection) : managedRuntime(connection), {
    storage,
    budget,
  });
}
