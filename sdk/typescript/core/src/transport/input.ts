import { record } from '../utils/json.js';
import { withSignal } from './abort.js';
import { maxAttachmentBytes, maxInputParts, start } from '../utils/input.js';
import type { AgentInput, InputPart, MediaInput } from '../types/input.js';

export function requestFormat(request: Request) {
  switch (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()) {
    case 'application/json':
      return 'json';
    case 'multipart/form-data':
      return 'multipart';
    default:
      return undefined;
  }
}

export function requestBody(headers: Headers, body: object, media?: MediaInput) {
  if (!media) {
    headers.set('Content-Type', 'application/json');
    return JSON.stringify(body);
  }
  // Fetch chooses the boundary. Use stable part indices, never client filenames.
  headers.delete('Content-Type');
  const form = new FormData();
  const content = media.parts.map((part, index) => {
    if (part.type === 'text') return part;
    const { type, mediaType, data } = part;
    const name = 'part-' + index;
    form.append(name, new Blob([new Uint8Array(data)], { type: mediaType }), name);
    return { type, mediaType };
  });
  form.append('body', JSON.stringify({ ...body, message: { content } }));
  return form;
}

function invalid(): never {
  throw new TypeError('Invalid agent request');
}

/** Parse a JSON or multipart message and untrusted context. Authenticate and limit body size first. */
export async function readAgentRequest(request: Request): Promise<{
  message: AgentInput;
  context: Record<string, unknown>;
}> {
  const format = requestFormat(request);
  if (!format) return invalid();
  const form = format === 'multipart' ? await request.formData() : undefined;
  const json = form ? form.get('body') : await request.text();
  if (typeof json !== 'string') return invalid();
  const body: unknown = JSON.parse(json);
  if (!record(body)) return invalid();
  const { message, ...context } = body;
  if (!form) {
    if (typeof message !== 'string' || !message.trim()) return invalid();
    return { message, context };
  }
  if (!record(message) || Object.keys(message).length !== 1) return invalid();
  const { content } = message;
  if (!Array.isArray(content) || content.length > maxInputParts) return invalid();
  const parts: InputPart[] = [];
  let bytes = 0;
  let fields = 1;
  for (const part of content) {
    if (!record(part) || Object.keys(part).length !== 2) return invalid();
    const { type, text, mediaType } = part;
    if (type === 'text' && typeof text === 'string') {
      parts.push({ type, text });
      continue;
    }
    if (type !== 'image' && type !== 'audio' && type !== 'file') return invalid();
    const file = form.get('part-' + parts.length);
    if (!file || typeof file === 'string' || typeof mediaType !== 'string' || file.type !== mediaType.toLowerCase())
      return invalid();
    fields++;
    bytes += file.size;
    if (bytes > maxAttachmentBytes) return invalid();
    parts.push({ type, mediaType, data: new Uint8Array(await file.arrayBuffer()) });
  }
  // Count all entries to catch duplicate names and unexpected extra parts.
  if (Array.from(form.keys()).length !== fields) return invalid();
  const { media } = start({ content: parts });
  if (!media) return invalid();
  return { message: { content: media.parts }, context };
}

// The standard route accepts input only. Extra fields belong to custom adapters.
export async function readTurn(request: Request, signal: AbortSignal) {
  if (request.method !== 'POST') return 'method_not_allowed';
  if (!requestFormat(request)) return 'unsupported_media_type';
  if (signal.aborted) return 'cancelled';
  const body = await withSignal(() => readAgentRequest(request), signal).catch(() => undefined);
  if (signal.aborted) return 'cancelled';
  if (!body || Object.keys(body.context).length) return 'invalid_request';
  return start(body.message);
}
