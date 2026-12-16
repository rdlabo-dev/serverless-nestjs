import { UnsupportedMedia } from './usage/limits.js';
import type { AgentInput } from './agent/input.js';
import type { RunResult } from './agent/turn.js';
import { agentError } from './transport/errors.js';
import { readAgentRequest, requestFormat } from './transport/input.js';

export { readAgentRequest } from './transport/input.js';
export { immediateReply, type ImmediateReply } from './request/immediate.js';

/** Accept an input-only POST. The host supplies identity, tools and limits in the run callback. */
export async function handleAgent(
  request: Request,
  run: (input: AgentInput, signal: AbortSignal) => Promise<RunResult>,
): Promise<Response> {
  if (request.method !== 'POST') return agentError('method_not_allowed');
  if (!requestFormat(request)) return agentError('unsupported_media_type');
  if (request.signal.aborted) return agentError('cancelled');
  const body = await readAgentRequest(request).catch(() => undefined);
  if (request.signal.aborted) return agentError('cancelled');
  if (!body || Object.keys(body.context).length) return agentError('invalid_request');
  try {
    const turn = await run(body.message, request.signal);
    return turn.toResponse();
  } catch (error) {
    if (error instanceof UnsupportedMedia) return agentError('unsupported_media_type');
    throw error;
  }
}
