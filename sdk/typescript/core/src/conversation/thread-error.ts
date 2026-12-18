import type { Usage } from '../agent/result.js';
export class StructuredThreadError extends Error {
  constructor(
    readonly response: Response,
    readonly usage?: Usage,
  ) {
    super('Thread request failed (' + response.status + ')');
    this.name = 'StructuredThreadError';
  }
}
