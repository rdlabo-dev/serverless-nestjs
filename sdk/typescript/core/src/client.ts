import { withSignal } from './transport/abort.js';
import { start } from './utils/input.js';
import type { AgentInput } from './types/input.js';
import { requestBody } from './transport/input.js';
import type { StandardSchemaV1 } from '@standard-schema/spec';
import type { ClientResult } from './types/wire.js';
export type { AgentResponse, ClientResult, ResponseMetadata } from './types/wire.js';
import { createParser } from 'eventsource-parser';
import { parseReply, type ReplySchema } from './transport/reply.js';
import type { Transcript } from './context/transcript.js';

/** Request an event stream with JSON as a fallback. */
export const agentAccept = 'text/event-stream, application/json;q=0.9';
/** Check whether a response carries server-sent events. */
export function isEventStream(contentType: string | null): boolean {
  return contentType?.split(';')[0]?.trim().toLowerCase() === 'text/event-stream';
}
type Progress = (stage: string, detail?: string) => void;

/** Report an unsuccessful agent request to the caller. */
export class AgentClientError extends Error {
  /** Build an error from an HTTP status and a parsed or raw response body. */
  static fromResponse(status: number, body: unknown): AgentClientError {
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {
        body = undefined;
      }
    }
    return failure(status, body);
  }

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
interface Decoder<R> {
  /** Append the next chunk of a server-sent event stream. */
  feed(chunk: string): void;
  /** Supply all response text received so far and decode only the new suffix. */
  cumulative(text: string): void;
  /** Close the decoder and validate the final reply, optionally supplied as a JSON body. */
  finish(json?: string): Promise<R>;
}

type DecoderOptions = { onProgress?: Progress; replySchema?: StandardSchemaV1<unknown, unknown> };
/** Decode streamed reply events incrementally. */
export function createReplyDecoder(options?: { onProgress?: Progress; replySchema?: never }): Decoder<ClientResult>;
export function createReplyDecoder<R>(options: {
  onProgress?: Progress;
  replySchema: ReplySchema<R>;
}): Decoder<ClientResult<R>>;
export function createReplyDecoder(options?: DecoderOptions) {
  return decoderFor(options);
}

function decoderFor({ onProgress: progress, replySchema }: DecoderOptions = {}) {
  let reply: object | undefined;
  function accept(value: unknown) {
    if (reply || !value || typeof value !== 'object' || Array.isArray(value)) throw failure(502, undefined);
    reply = value;
  }
  const parser = createParser({
    onEvent({ event, data }) {
      if (reply) throw failure(502, undefined);
      if (event === 'progress') {
        const value = parse(data);
        if (!value || typeof value !== 'object' || !('stage' in value) || typeof value.stage !== 'string')
          throw failure(502, undefined);
        const detail = 'detail' in value ? value.detail : undefined;
        if (detail !== undefined && typeof detail !== 'string') throw failure(502, undefined);
        progress?.(value.stage, detail);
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
  let closed = false;
  function ensureOpen() {
    if (closed) throw failure(502, undefined);
  }
  function feed(text: string, offset = 0) {
    ensureOpen();
    try {
      if (text.length < offset) throw failure(502, undefined);
      parser.feed(text.slice(offset));
    } catch (error) {
      closed = true;
      throw error;
    }
  }
  return {
    feed(chunk: string) {
      feed(chunk);
    },
    cumulative(text: string) {
      feed(text, consumed);
      consumed = text.length;
    },
    async finish(json?: string) {
      ensureOpen();
      closed = true;
      if (json !== undefined) accept(parse(json));
      if (!reply) throw failure(502, undefined);
      try {
        return await parseReply(reply, replySchema);
      } catch {
        throw new AgentClientError(502, 'invalid_response', 'Invalid agent response');
      }
    },
  };
}

interface ClientOptions {
  /** The assistant endpoint accepting JSON or multipart POST bodies. */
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
/** Send requests to an agent endpoint and receive its replies. */
export interface AgentClient<R = ClientResult> {
  /** Send one message and resolve the decoded reply. */
  send(message: AgentInput, options?: SendOptions): Promise<R>;
}
/** Create an HTTP client for an agent endpoint. */
export function createAgentClient(options: ClientOptions & { replySchema?: never }): AgentClient<ClientResult>;
export function createAgentClient<R>(
  options: ClientOptions & { replySchema: ReplySchema<R> },
): AgentClient<ClientResult<R>>;
export function createAgentClient(options: ClientOptions & { replySchema?: StandardSchemaV1<unknown, unknown> }) {
  return {
    async send(
      input: AgentInput,
      { context = {}, onProgress, signal }: SendOptions = {},
    ): Promise<ClientResult<unknown>> {
      const headers = new Headers(options.headers);
      headers.set('Accept', agentAccept);
      const { input: message, media } = start(input);
      if (typeof input !== 'string' && !message) throw new TypeError('Invalid agent input');
      const { body, transcript } = options.history
        ? await options.history.prepare(message, context)
        : { body: { ...context, message }, transcript: undefined };
      const response = await (options.fetch ?? fetch)(options.endpoint, {
        method: 'POST',
        headers,
        body: requestBody(headers, body, media),
        signal,
      });
      if (!response.ok) throw failure(response.status, await response.json().catch(() => undefined));
      const decoder = decoderFor({ onProgress, replySchema: options.replySchema });
      let json: string | undefined;
      if (isEventStream(response.headers.get('content-type'))) {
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
        } catch (error) {
          await reader.cancel().catch(() => {});
          throw error;
        } finally {
          reader.releaseLock();
        }
      } else json = await response.text();
      signal?.throwIfAborted();
      const result = await withSignal(() => decoder.finish(json), signal);
      signal?.throwIfAborted();
      if (transcript && result.finishReason === 'completed') {
        const checkpoint = transcript.advance(result.meta.checkpoint);
        if (checkpoint) result.meta.checkpoint = checkpoint;
        else delete result.meta.checkpoint;
      }
      return result;
    },
  };
}
