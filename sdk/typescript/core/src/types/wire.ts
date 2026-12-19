// Public JSON shapes shared by the browser and server. Keep independent of runtime and schema libraries.
/** The public balance: limit, settled spend and what remains. */
export interface TokenBudget {
  limitTokens: number;
  usedTokens: number;
  remainingTokens: number;
}

/** A run's total token count and the account balance after settlement. */
export interface TokenReport {
  usage: { totalTokens: number | null };
  budget: TokenBudget;
}

/** Display this preview to the user and return its interruptId with their decision before it expires. */
export interface Interrupt {
  readonly title?: string;
  readonly interruptId: string;
  readonly changes?: import('../tools/preview.js').ToolPreview['changes'];
  readonly warnings?: readonly string[];
  readonly summary: string;
  readonly expiresAt: number;
}
/** Public thread and usage information returned alongside a reply, with optional balance and checkpoint. */
export interface ResponseMetadata {
  threadId: string | null;
  usage: TokenReport['usage'];
  budget?: TokenBudget;
  checkpoint?: { through: string; summary: string };
}

/** Successful JSON body or terminal SSE reply, before client validation. */
export type AgentResponse<T = { text: string; finishReason: 'completed' }> =
  | { data: T; meta: ResponseMetadata & { interrupt?: never } }
  | {
      data: { text: string };
      meta: ResponseMetadata & { threadId: string; interrupt: Interrupt; checkpoint?: never };
    };

/** Validated business data or a control message, never both. */
export type ClientResult<T = { text: string }> =
  | { finishReason: 'completed'; data: T; meta: ResponseMetadata }
  | { finishReason: 'interrupted'; interrupt: Interrupt; meta: ResponseMetadata & { threadId: string } };
