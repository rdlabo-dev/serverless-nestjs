/** A text segment or an image, audio clip or file with its media type and bytes. */
export type InputPart =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image' | 'audio' | 'file'; readonly mediaType: string; readonly data: Uint8Array };

/** A user message supplied as plain text or an ordered sequence of text and media parts. */
export type AgentInput = string | { readonly content: readonly InputPart[] };

export interface MediaInput {
  parts: InputPart[];
  bytes: number;
}
