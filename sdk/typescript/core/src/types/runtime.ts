import type { Conversation } from '../context/conversation.js';
import type { ConversationResult } from '../transport/http.js';
import type { MediaInput } from './input.js';
import type { ResolvedRequest } from '../agent/request.js';
import type { Observation } from '../conversation/observation.js';
import type { ToolOperation } from '../tools/registry.js';

// The adapter carries its runtime so the root never loads optional peers.
export const connectModel = Symbol('connectModel');
export type AdapterSettings = ModelFacts & { tools?: Record<string, ToolOperation<object>> };
export interface AdapterModel<R = unknown> {
  [connectModel](settings: AdapterSettings): R;
}

export interface ModelFacts {
  /** Per-model prices for cost-aware routing. */
  rates?: import('./usage.js').Rates;
  /** Optional UTF-8 JSON message limits keyed by model id, excluding tool schemas. */
  modelInputBytes?: import('../context/live-history.js').ModelInputBytes;
  /** Observed usage and reviewer decisions. */
  modelHistory?: import('../routing/outcomes.js').ModelHistory;
}

export interface ThreadExecution extends ResolvedRequest {
  media?: MediaInput & { tiers: import('./provider.js').Tier[] };
  observation: Observation;
  signal: AbortSignal;
}
export interface Runtime {
  supportsMaxOutputTokens?: boolean;
  mediaTiers?(media: MediaInput): import('./provider.js').Tier[];
  catalog: readonly { name: string; title?: string }[];
  names: readonly string[];
  run(message: string, execution: ThreadExecution, state?: Conversation): Promise<ConversationResult>;
}
