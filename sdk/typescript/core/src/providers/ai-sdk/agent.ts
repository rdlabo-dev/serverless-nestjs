import type { LanguageModel } from 'ai';
import { aiSdkDecisions } from './decisions.js';
import {
  connectModel, type AdapterModel, type Preset, type Config, type ProtectedOptions, agentFactory,
} from '../../agent/create.js';
import { managedRuntime, type AssistantOptions, type ModelProvider } from './managed.js';
import { directAssistant, isDirect, type DirectAssistantOptions } from '../../agent/direct.js';
import type { AgentOperation } from '../../tools/registry.js';
import type { ManagedEntry } from './registry.js';

export type Provider = Extract<NonNullable<AssistantOptions['provider']>, { models: object }> | DirectAssistantOptions['provider'];
export type AgentOptions<C extends object = object, N extends string = string> =
  | Config<AssistantOptions, C, N, ManagedEntry<C>>
  | Config<DirectAssistantOptions | (Preset & { provider: Provider }), C, N>;
export type AuthenticatedAgentOptions<T extends Record<string, AgentOperation<never, true>>, P> =
  ProtectedOptions<AgentOptions<never>, T, P>;

type Connection = DirectAssistantOptions | AssistantOptions;
export const createAgent = agentFactory<AgentOptions, AgentOptions<never>, Connection>(
  config => isDirect(config) ? directAssistant(config) : managedRuntime(config),
);

export interface AiSdkModel extends ModelProvider, AdapterModel {}

/** Use one tool-calling, structured-output model for every stage. */
export function aiSdk(model: LanguageModel): AiSdkModel {
  return {
    models: { routine: model, reasoning: model, advanced: model },
    jev: aiSdkDecisions(model),
    [connectModel](settings): import('../../agent/conversation.js').Runtime {
      return managedRuntime({ ...settings, provider: this });
    },
  };
}
