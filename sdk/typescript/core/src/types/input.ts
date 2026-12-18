export type InputPart =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image' | 'audio' | 'file'; readonly mediaType: string; readonly data: Uint8Array };

export type AgentInput = string | { readonly content: readonly InputPart[] };

export interface MediaInput {
  parts: InputPart[];
  bytes: number;
}
