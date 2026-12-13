import type { TurnResponse } from './transport/wire.js';
export type { TurnResponse } from './transport/wire.js';
import { createParser } from 'eventsource-parser';
import { parseReply, type StructuredClientReply, type ReplySchema } from './transport/reply.js';
export type { StructuredClientReply } from './transport/reply.js';
import type { Checkpoint } from './context/compaction.js';
import type { Transcript } from './context/transcript.js';

export const agentAccept = 'text/event-stream, application/json;q=0.9';
export type ClientReply<Reply extends object = TurnResponse> = Reply & { checkpoint?: Checkpoint };
type Progress = (stage: string, detail?: string) => void;

export class AgentClientError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AgentClientError';
  }
}
function failure(status: number, data: unknown) {
  const value = data && typeof data === 'object' ? data : {};
  return new AgentClientError(
    status,
    'code' in value && typeof value.code === 'string' ? value.code : 'unknown',
    'message' in value && typeof value.message === 'string' ? value.message : 'Agent request failed.',
  );
}
function parse(text: string) {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw failure(502, undefined);
  }
}

// Incremental decoding for fetch, XHR and other transports. Never publish a
// partial reply after a truncated stream or a second terminal event.
export function createReplyDecoder(progress?: Progress) {
  let reply: object | undefined;
  function accept(value: unknown) {
    if (reply || !value || typeof value !== 'object' || Array.isArray(value)) throw failure(502, undefined);
    reply = value;
  }
  const parser = createParser({
    onEvent({ event, data }) {
      if (reply) throw failure(502, undefined);
      if (event === 'progress') {
        const value = data.startsWith('{') ? parse(data) : { stage: data };
        if (value && typeof value === 'object' && 'stage' in value && typeof value.stage === 'string')
          progress?.(value.stage, 'detail' in value && typeof value.detail === 'string' ? value.detail : undefined);
      } else if (event === 'reply') accept(parse(data));
      else if (event === 'error') {
        const error = parse(data);
        const status = typeof error === 'object' && error && 'status' in error ? error.status : error;
        throw failure(
          typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500,
          error,
        );
      }
    },
  });
  let consumed = 0;
  return {
    feed(chunk: string) {
      parser.feed(chunk);
    },
    cumulative(text: string) {
      if (text.length < consumed) throw failure(502, undefined);
      parser.feed(text.slice(consumed));
      consumed = text.length;
    },
    finish(json?: string) {
      if (json !== undefined) accept(parse(json));
      if (!reply) throw failure(502, undefined);
      return reply;
    },
  };
}

interface ClientOptions {
  /** The assistant endpoint accepting `POST` JSON bodies. */
  endpoint: string | URL;
  /** Fetch implementation for non-browser transports. */
  fetch?: typeof fetch;
  /** Extra headers on every request (authentication belongs here). */
  headers?: HeadersInit;
  /** Attach local history to each send; `transcript` renders prior turns for the model. */
  history?: {
    /** Build the request body; `context` is the caller-supplied per-send data. */
    prepare(
      message: string,
      context: object,
    ): { body: object; transcript?: Transcript } | Promise<{ body: object; transcript?: Transcript }>;
  };
}
type SendOptions = { context?: object; onProgress?: Progress; signal?: AbortSignal };
export interface AgentClient<R = ClientReply> {
  send(message: string, options?: SendOptions): Promise<R>;
}
export function createAgentClient(options: ClientOptions & { replySchema?: never }): AgentClient<ClientReply>;
export function createAgentClient<R extends object>(
  options: ClientOptions & { replySchema: ReplySchema<R> },
): AgentClient<StructuredClientReply<R>>;
export function createAgentClient(options: ClientOptions & { replySchema?: { parse(value: unknown): object } }) {
  return {
    async send(
      message: string,
      { context = {}, onProgress, signal }: SendOptions = {},
    ): Promise<ClientReply | StructuredClientReply<object>> {
      const headers = new Headers(options.headers);
      headers.set('Accept', agentAccept);
      headers.set('Content-Type', 'application/json');
      const { body, transcript } = options.history
        ? await options.history.prepare(message, context)
        : { body: { ...context, message }, transcript: undefined };
      const response = await (options.fetch ?? fetch)(options.endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal,
      });
      if (!response.ok) throw failure(response.status, await response.json().catch(() => undefined));
      const decoder = createReplyDecoder(onProgress);
      let raw: object;
      if (response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'text/event-stream') {
        if (!response.body) throw failure(502, undefined);
        const reader = response.body.getReader();
        const text = new TextDecoder();
        try {
          for (;;) {
            const part = await reader.read();
            if (part.done) break;
            decoder.feed(text.decode(part.value, { stream: true }));
          }
          decoder.feed(text.decode());
          raw = decoder.finish();
        } catch (error) {
          await reader.cancel().catch(() => {});
          throw error;
        } finally {
          reader.releaseLock();
        }
      } else raw = decoder.finish(await response.text());
      signal?.throwIfAborted();
      let result;
      try {
        result = parseReply(raw, options.replySchema);
      } catch {
        throw failure(502, undefined);
      }
      signal?.throwIfAborted();
      if (transcript) result.checkpoint = transcript.advance(result.checkpoint);
      return result;
    },
  };
}
