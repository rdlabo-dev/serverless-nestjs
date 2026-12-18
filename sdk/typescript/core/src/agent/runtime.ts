import type { Conversation } from '../context/conversation.js';
import type { ConversationResult } from '../transport/http.js';
import type { MediaInput } from './input.js';
import type { ResolvedRequest } from './request.js';
import type { Observation } from '../conversation/observation.js';

export interface ThreadExecution extends ResolvedRequest {
  media?: MediaInput & { tiers: import('../providers/contract.js').Tier[] };
  observation?: Observation;
}
export interface Runtime {
  readonly recentCount: number;
  supportsMaxOutputTokens?: boolean;
  mediaTiers?(media: MediaInput): import('../providers/contract.js').Tier[];
  catalog: readonly { name: string; title?: string }[];
  names: readonly string[];
  run(
    message: string,
    state?: Conversation,
    signal?: AbortSignal,
    execution?: ThreadExecution,
  ): Promise<ConversationResult>;
}
