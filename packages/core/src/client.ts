import { start, type AgentInput } from './agent/input.js';
import { requestBody } from './transport/input.js';
export { readAgentRequest } from './transport/input.js';
import type { StandardSchemaV1 } from '@standard-schema/spec';
import type { TurnResponse } from './transport/wire.js';
export type { TurnResponse } from './transport/wire.js';
import { createParser } from 'eventsource-parser';
import { parseReply, type StructuredClientReply, type ReplySchema } from './transport/reply.js';
export type { StructuredClientReply } from './transport/reply.js';
import type { Checkpoint } from './context/compaction.js';
import type { Transcript } from './context/transcript.js';

export const agentAccept = 'text/event-stream, application/json;q=0.9';
export function isEventStream(contentType: string | null): boolean {
  return contentType?.split(';')[0]?.trim().toLowerCase() === 'text/event-stream';
}
export type ClientReply<Reply extends object = TurnResponse> = Reply & { checkpoint?: Checkpoint };
type Progress = (stage: string, detail?: string) => void;

export class AgentClientError extends Error {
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
  feed(chunk: string): void;
  cumulative(text: string): void;
  finish(json?: string): Promise<R>;
}

type DecoderOptions = { onProgress?: Progress; replySchema?: StandardSchemaV1<unknown, unknown> };
export function createReplyDecoder(options?: { onProgress?: Progress; replySchema?: never }): Decoder<ClientReply>;
export function createReplyDecoder<R>(options: {
  onProgress?: Progress;
  replySchema: ReplySchema<R>;
}): Decoder<StructuredClientReply<R>>;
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

// A validator may outlive the request. Race its result, keeping late failures handled.
async function finishReply<T>(validate: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return validate();
  signal.throwIfAborted();
  let abort: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([cancelled, validate()]);
  } finally {
    signal.removeEventListener('abort', abort!);
  }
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
export interface AgentClient<R = ClientReply> {
  send(message: AgentInput, options?: SendOptions): Promise<R>;
}
export function createAgentClient(options: ClientOptions & { replySchema?: never }): AgentClient<ClientReply>;
export function createAgentClient<R>(
  options: ClientOptions & { replySchema: ReplySchema<R> },
): AgentClient<StructuredClientReply<R>>;
export function createAgentClient(options: ClientOptions & { replySchema?: StandardSchemaV1<unknown, unknown> }) {
  return {
    async send(
      input: AgentInput,
      { context = {}, onProgress, signal }: SendOptions = {},
    ): Promise<ClientReply | StructuredClientReply<unknown>> {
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
      const result = await finishReply(() => decoder.finish(json), signal);
      signal?.throwIfAborted();
      if (transcript) {
        const meta = 'meta' in result ? result.meta : result;
        meta.checkpoint = transcript.advance(meta.checkpoint);
      }
      return result;
    },
  };
}
