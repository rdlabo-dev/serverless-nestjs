import type { TurnUsage } from '../usage/accounting.js';
export class StructuredThreadError extends Error {
  constructor(
    readonly response: Response,
    readonly usage?: TurnUsage,
  ) {
    super('Thread request failed (' + response.status + ')');
    this.name = 'StructuredThreadError';
  }
}
