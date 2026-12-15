// Public JSON shapes shared by the browser and server. Keep independent of runtime and schema libraries.
/** The public balance: limit, settled spend and what remains. */
export interface TokenBudget {
  limitTokens: number;
  usedTokens: number;
  remainingTokens: number;
}

export interface TokenReport {
  usage: { totalTokens: number };
  budget: TokenBudget;
}

export interface Interrupt {
  readonly interruptId: string;
  readonly summary: string;
  readonly expiresAt: number;
}
export type TurnResponse = {
  text: string;
  threadId: string | null;
  usage: TokenReport['usage'];
  budget?: TokenBudget;
} & ({ finishReason: 'completed' } | { finishReason: 'interrupted'; threadId: string; interrupt: Interrupt });
