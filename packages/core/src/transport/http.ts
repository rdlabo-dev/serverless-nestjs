import { InvalidAdmission } from '../usage/limits.js';
import { assistantError, type AssistantErrorCode } from './errors.js';
import type { Conversation } from '../context/conversation.js';
import type { TurnAccounting, TokenReport } from '../usage/budget.js';

// Only publish token counts. Samples, pricing and conversation state stay server-side.
export function replyResponse(body: unknown, { budget, usage }: TurnAccounting) {
  if (budget) {
    const { limitTokens, usedTokens, remaining } = budget;
    const fields = body && typeof body === 'object' && !Array.isArray(body) ? body : { reply: body };
    const report: TokenReport = { usage: { tokens: usage.tokens }, budget: { limitTokens, usedTokens, remaining } };
    body = { ...fields, ...report };
  }
  return Response.json(body, { headers: { 'Cache-Control': 'no-store' } });
}

export interface ConversationResult extends TurnAccounting {
  maxStepsReached?: boolean;
  /** Stable machine-readable failure; check before displaying `reply`. */
  errorCode?: AssistantErrorCode;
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
  if (request.method !== 'POST') return assistantError('method_not_allowed');
  if (validated !== undefined) return validated.trim() ? validated : assistantError('invalid_request');
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json')
    return assistantError('unsupported_media_type');
  const body: unknown = await request.json().catch(() => null);
  if (
    !body ||
    typeof body !== 'object' ||
    Object.keys(body).length !== 1 ||
    !Object.hasOwn(body, 'message') ||
    !('message' in body) ||
    typeof body.message !== 'string' ||
    !body.message.trim()
  )
    return assistantError('invalid_request');
  return body.message;
}
