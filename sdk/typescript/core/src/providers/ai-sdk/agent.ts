import type { LanguageModel } from 'ai';
import { aiSdkDecisions } from './decisions.js';
import {
  connectModel, type AdapterModel, type Preset, type Config, type ProtectedOptions, agentFactory,
} from '../../agent/create.js';
import { managedRuntime, type AssistantOptions, type ModelProvider, type AssistantProvider, type PresetProvider, type ManagedOptions } from './managed.js';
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

type Tiers = PresetProvider['models'];
type ConnectionSettings = Pick<ManagedOptions, 'contextBytes' | 'recall'>;

export interface AiSdkModel extends ModelProvider, AdapterModel {}
export interface AiSdkConnection extends AdapterModel {
  readonly [connectModel]: (settings: import('../../agent/create.js').AdapterSettings) => unknown;
}

// The adapter supplies the additional tool types only when this entry is imported.
declare module '../../agent/create.js' {
  interface ModelOptions<C extends object, N extends string> {
    sdk: Config<ConnectionSettings & {
      model: AiSdkConnection;
      tools?: Record<string, ManagedEntry<object>>;
      budget?: ManagedOptions['budget'];
      models?: never;
      reviewer?: never;
    } & Omit<import('../../agent/create.js').AdapterSettings, 'tools' | 'budget'>, C, N, ManagedEntry<C>>;
  }
}

/** Connect a single model, a tier map with its classifier, or a provider resolving model ids. */
export function aiSdk(model: LanguageModel): AiSdkModel;
export function aiSdk(provider: ModelProvider): AiSdkConnection;
export function aiSdk(provider: PresetProvider, models?: Partial<Tiers>): AiSdkConnection;
export function aiSdk(provider: AssistantProvider, models: Tiers): AiSdkConnection;
export function aiSdk(model: LanguageModel | ModelProvider | AssistantProvider, models?: Partial<Tiers>) {
  if (typeof model === 'object' && 'jev' in model) {
    const connection = { provider: model, models } as import('./managed.js').ConnectedOptions;
    return {
      [connectModel](settings: import('../../agent/create.js').AdapterSettings) {
        return managedRuntime({ ...settings, ...connection });
      },
    };
  }
  if (models !== undefined) throw new TypeError('A single model supplies its own tiers');
  const single: AiSdkModel = {
    models: { routine: model, reasoning: model, advanced: model },
    jev: aiSdkDecisions(model),
    [connectModel](settings): import('../../agent/conversation.js').Runtime {
      return managedRuntime({ ...settings, provider: this });
    },
  };
  return single;
}
