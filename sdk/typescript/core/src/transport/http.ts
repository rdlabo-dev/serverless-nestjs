import { withSignal } from './abort.js';
import { usageSummary } from '../usage/cost.js';
import { projectedResponse } from './projection.js';
import { InvalidAdmission } from '../usage/limits.js';
import { agentError, type AgentErrorCode } from './errors.js';
import type { Checkpoint } from '../context/compaction.js';
import type { Conversation } from '../context/conversation.js';
import type { TurnAccounting } from '../types/result.js';
import type { ResponseMetadata } from '../types/wire.js';

// Only publish token counts. Samples, pricing and conversation state stay server-side.
export function replyResponse(
  data: unknown,
  { budget, usage }: Pick<ResponseMetadata, 'usage' | 'budget'>,
  checkpoint?: Checkpoint,
) {
  const meta = {
    threadId: null,
    usage: { totalTokens: usageSummary(usage).totalTokens },
    ...(budget && {
      budget: {
        limitTokens: budget.limitTokens,
        usedTokens: budget.usedTokens,
        remainingTokens: budget.remainingTokens,
      },
    }),
    ...(checkpoint && { checkpoint: { through: checkpoint.through, summary: checkpoint.summary } }),
  };
  return projectedResponse({ data, meta }, { 'Cache-Control': 'no-store' });
}

export interface ConversationResult extends TurnAccounting {
  maxStepsReached?: boolean;
  /** Stable machine-readable failure; check before displaying `reply`. */
  errorCode?: AgentErrorCode;
  /** The reply text — on failure a fallback, not a generated answer. */
  reply: string;
  /** The conversation state to persist for the next turn. */
  state: Conversation;
}

export class BudgetDenied extends Error {
  readonly response: Response;
  constructor(response: unknown) {
    super('Assistant budget reservation denied');
    if (!(response instanceof Response)) throw new InvalidAdmission('Agent budget denials require a Response');
    this.response = response;
    this.name = 'BudgetDenied';
  }
}

// Conversation state contains server-side evidence. Never accept it from the wire.
export async function requestMessage(request: Request, validated?: string) {
  if (request.method !== 'POST') return agentError('method_not_allowed');
  if (validated !== undefined) return validated.trim() ? validated : agentError('invalid_request');
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json')
    return agentError('unsupported_media_type');
  const body: unknown = await withSignal(() => request.json(), request.signal).catch(() => null);
  if (request.signal.aborted) return agentError('cancelled');
  if (
    !body ||
    typeof body !== 'object' ||
    Object.keys(body).length !== 1 ||
    !Object.hasOwn(body, 'message') ||
    !('message' in body) ||
    typeof body.message !== 'string' ||
    !body.message.trim()
  )
    return agentError('invalid_request');
  return body.message;
}
