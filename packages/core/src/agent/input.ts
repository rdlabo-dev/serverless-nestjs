export type InputPart =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image' | 'audio' | 'file'; readonly mediaType: string; readonly data: Uint8Array };

export type AgentInput = string | { readonly content: readonly InputPart[] };

export interface MediaInput {
  parts: InputPart[];
  bytes: number;
}

export const maxInputParts = 32;
export const maxAttachmentBytes = 10 * 1024 * 1024;

const invalid = { kind: 'start', input: '' } as const;

// Snapshot before the first await, including Buffer views. Only the text
// representation is eligible for conversation history and classification.
export function start(input: AgentInput): { kind: 'start'; input: string; media?: MediaInput } {
  if (typeof input === 'string') return { kind: 'start', input };
  if (!input || !Array.isArray(input.content) || input.content.length > maxInputParts) return invalid;
  const parts: InputPart[] = [];
  const text: string[] = [];
  let bytes = 0;
  for (const part of input.content) {
    if (!part) return invalid;
    const { type } = part;
    if (type === 'text') {
      if (typeof part.text !== 'string' || !part.text.trim()) return invalid;
      parts.push({ type, text: part.text });
      text.push(part.text);
      continue;
    }
    const { mediaType, data } = part;
    if (type !== 'image' && type !== 'audio' && type !== 'file') return invalid;
    if (typeof mediaType !== 'string') return invalid;
    const [category, subtype, extra] = mediaType.split('/');
    if (!category || !subtype || extra !== undefined || mediaType.trim() !== mediaType) return invalid;
    if (type !== 'file' && !mediaType.startsWith(type + '/')) return invalid;
    if (!(data instanceof Uint8Array) || !data.byteLength) return invalid;
    bytes += data.byteLength;
    if (bytes > maxAttachmentBytes) return invalid;
    parts.push({ type, mediaType, data: new Uint8Array(data) });
    text.push('[' + type + ' attachment]');
  }
  return { kind: 'start', input: text.join('\n'), ...(bytes && { media: { parts, bytes } }) };
}
