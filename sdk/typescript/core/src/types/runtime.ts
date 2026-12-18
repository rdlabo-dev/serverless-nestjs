import type { Conversation } from '../context/conversation.js';
import type { ConversationResult } from '../transport/http.js';
import type { MediaInput } from './input.js';
import type { ResolvedRequest } from '../agent/request.js';
import type { Observation } from '../conversation/observation.js';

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
  observation?: Observation;
}
export interface Runtime {
  readonly recentCount: number;
  supportsMaxOutputTokens?: boolean;
  mediaTiers?(media: MediaInput): import('./provider.js').Tier[];
  catalog: readonly { name: string; title?: string }[];
  names: readonly string[];
  run(
    message: string,
    state?: Conversation,
    signal?: AbortSignal,
    execution?: ThreadExecution,
  ): Promise<ConversationResult>;
}
