import {
  type Config, type ProtectedOptions, agentFactory,
} from '../../agent/create.js';
import { managedRuntime, type AssistantOptions } from '../../agent/managed.js';
import { directAssistant, isDirect, type DirectAssistantOptions } from '../../agent/direct.js';
import type { AgentOperation } from '../../tools/registry.js';
import type { TokenAllowance } from '../../usage/budget.js';
import type { ManagedEntry } from './registry.js';

export type Provider = Extract<NonNullable<AssistantOptions['provider']>, { models: object }> | DirectAssistantOptions['provider'];
type Preset = Omit<DirectAssistantOptions, 'provider' | 'models' | 'tools' | 'budget'> & {
  provider: Provider;
  models?: never;
  tools?: Record<string, AgentOperation<object, false>>;
  budget?: TokenAllowance | ReturnType<typeof import('../../usage/policy.js').createBudget>;
};
export type AgentOptions<C extends object = object, N extends string = string> =
  | Config<AssistantOptions, C, N, ManagedEntry<C>>
  | Config<DirectAssistantOptions | Preset, C, N>;
export type AuthenticatedAgentOptions<T extends Record<string, AgentOperation<never, true>>, P> =
  ProtectedOptions<AgentOptions<never>, T, P>;

type Connection = DirectAssistantOptions | AssistantOptions;
export const createAgent = agentFactory<AgentOptions, AgentOptions<never>, Connection>(
  config => isDirect(config) ? directAssistant(config) : managedRuntime(config),
);
