import type { ToolOperation } from '../tools/registry.js';
import { directAssistant, isDirect, type DirectAssistantOptions } from './direct.js';
import { managedRuntime, type AssistantOptions } from './managed.js';
import { bindAgent, type Agent } from './conversation.js';
import { allowanceOptions, type BudgetOptions } from './request.js';
import type { TokenAllowance } from '../usage/budget.js';

type Connection = AssistantOptions | DirectAssistantOptions;
export type Provider = NonNullable<Connection['provider']>;
type Config<O, C extends object, N extends string> = O extends Connection
  ? Omit<O, 'tools' | 'context' | 'memory' | 'threads' | 'budget'> & {
      memory?: never;
      context?: never;
      threads?: never;
      budget?: BudgetOptions | Exclude<O['budget'], TokenAllowance>;
    } & (object extends C ? Pick<O, 'tools'> : { tools: Record<N, ToolOperation<C>> })
  : never;
export type AgentOptions<C extends object = object, Name extends string = string> = Config<Connection, C, Name>;

/** Register the provider and tools once. Supply user services and permissions on each run. */
export function createAgent<Name extends string>(
  options: AgentOptions & { tools: Record<Name, unknown> },
): Agent<object, Name>;
export function createAgent(options: AgentOptions): Agent;
export function createAgent<C extends object, Name extends string = string>(
  options: AgentOptions<C, Name> & { tools: Record<Name, ToolOperation<C>> },
): Agent<C, Name>;
export function createAgent(options: AgentOptions | AgentOptions<never>): Agent | Agent<never> {
  if (options.context !== undefined || options.memory !== undefined || options.threads !== undefined)
    throw new TypeError('Use storage.conversations at startup and context at run time');
  if (
    options.schema !== undefined ||
    options.prepare !== undefined ||
    options.reply !== undefined ||
    options.presentation !== undefined
  )
    throw new TypeError('Use createScreenAgent for screen policies and a request schema');
  const { budget } = options;
  if (budget && typeof budget === 'object' && 'scope' in budget) throw new TypeError('Use budget.accountId');
  // Only registration erases the service type. Both run methods require it.
  const connection = (
    budget && typeof budget === 'object' && !('reserve' in budget)
      ? { ...options, budget: allowanceOptions(budget) }
      : options
  ) as Connection;
  return bindAgent(isDirect(connection) ? directAssistant(connection) : managedRuntime(connection), options);
}
