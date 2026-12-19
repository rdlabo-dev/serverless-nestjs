import { InvalidAdmission } from '../usage/limits.js';
import type { AgentErrorCode } from './errors.js';
import type { Conversation } from '../context/conversation.js';
import type { TurnAccounting } from '../types/result.js';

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
