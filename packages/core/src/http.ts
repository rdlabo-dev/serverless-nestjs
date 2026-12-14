import type { ConversationInput } from './request/transcript.js';
import { bindRequestAgent, type RequestAgentOptions } from './request/register.js';
import type { RequestAgent } from './request/handler.js';
import type { RequestTool } from './tools/policies.js';
import type { z } from 'zod';

export type { RequestAgentOptions, RequestAgent };
export type { TurnContext } from './request/options.js';
export { defineReads } from './tools/catalog.js';
export { draftReply, formatReply, type DraftRead } from './tools/policies.js';

// Contextually type prepare(input, question) even when the transcript arrives via an object spread.
export function createAgentHandler<
  I extends object,
  C extends object,
  R extends object = import('./tools/controls.js').Step,
  Facts extends object = object,
  Scope = string,
  T extends Record<string, RequestTool<C, R>> = Record<string, RequestTool<C, R>>,
  Fields extends z.ZodRawShape = {},
  Q extends ConversationInput = ConversationInput,
>(
  options: Extract<RequestAgentOptions<I, C, R, Facts, Scope, T, Fields, Q>, { transcript: object }>,
): RequestAgent<I, R, Facts>;
export function createAgentHandler<
  I extends object,
  C extends object,
  R extends object = import('./tools/controls.js').Step,
  Facts extends object = object,
  Scope = string,
  T extends Record<string, RequestTool<C, R>> = Record<string, RequestTool<C, R>>,
  Fields extends z.ZodRawShape = {},
  Q extends ConversationInput = ConversationInput,
>(options: RequestAgentOptions<I, C, R, Facts, Scope, T, Fields, Q>): RequestAgent<I, R, Facts>;
export function createAgentHandler(options: object) {
  return bindRequestAgent(options as RequestAgentOptions<object, object, object>);
}
