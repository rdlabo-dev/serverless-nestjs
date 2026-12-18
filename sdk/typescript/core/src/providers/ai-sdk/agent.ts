import type { LanguageModel } from 'ai';
import { aiSdkDecisions } from './decisions.js';
import { connectModel, type AdapterModel, type Config, type AdapterSettings } from '../../agent/create.js';
import {
  managedRuntime,
  type ModelProvider,
  type AssistantProvider,
  type PresetProvider,
  type ManagedOptions,
} from './managed.js';
import type { ManagedEntry } from './registry.js';

type Tiers = PresetProvider['models'];
type ConnectionSettings = Pick<ManagedOptions, 'contextBytes' | 'recall'>;

export interface AiSdkModel extends ModelProvider, AdapterModel {}
export interface AiSdkConnection extends AdapterModel {
  readonly [connectModel]: (settings: AdapterSettings) => unknown;
}

// The adapter supplies the additional tool types only when this entry is imported.
declare module '../../agent/create.js' {
  interface ModelOptions<C extends object, N extends string> {
    sdk: Config<
      ConnectionSettings & {
        model: AiSdkConnection;
        tools?: Record<string, ManagedEntry<object>>;
        budget?: ManagedOptions['budget'];
        models?: never;
        reviewer?: never;
      } & Omit<AdapterSettings, 'tools' | 'budget'>,
      C,
      N,
      ManagedEntry<C>
    >;
  }
}

/** Connect a single model, a tier map with its classifier, or a provider resolving model ids. */
export function aiSdk(model: LanguageModel): AiSdkModel;
export function aiSdk(provider: ModelProvider): AiSdkConnection;
export function aiSdk(provider: PresetProvider, models?: Partial<Tiers>): AiSdkConnection;
export function aiSdk(provider: AssistantProvider, models: Tiers): AiSdkConnection;
export function aiSdk(model: LanguageModel | ModelProvider | AssistantProvider, models?: Partial<Tiers>) {
  if (model && typeof model === 'object' && 'jev' in model) {
    const connection = { provider: model, models } as import('./managed.js').ConnectedOptions;
    return {
      [connectModel](settings: AdapterSettings) {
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
