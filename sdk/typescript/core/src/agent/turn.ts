import { FinishReason, type RunResult, type Usage } from './result.js';
import { usageSummary } from '../usage/cost.js';
import { projectedResponse } from '../transport/projection.js';
import type { Interrupt } from '../tools/confirmation.js';
import { agentError, errorMessage, type AgentErrorCode } from '../transport/errors.js';
import { tokenTotal } from '../usage/accounting.js';
import type { TurnUsage } from '../usage/contract.js';
import type { TurnAccounting } from '../usage/budget.js';

// Settlement retains known counts. A partial total must never be reported as complete.
export function publicUsage(usage?: TurnUsage): Usage {
  const calls = usage?.calls ?? [];
  const summary = usage ? usageSummary(usage) : { totalTokens: 0, cost: 0 };
  return {
    totalTokens: summary.totalTokens,
    inputTokens: tokenTotal(calls, 'inputTokens'),
    outputTokens: tokenTotal(calls, 'outputTokens'),
    cost: summary.cost,
    calls,
    entries: usage?.entries ?? [],
    ...(usage?.budgetStopped && { budgetStopped: true }),
  };
}

export function failureReason(code: AgentErrorCode, maxStepsReached = false) {
  if (code === 'cancelled') return FinishReason.Cancelled;
  if (code === 'budget_exceeded') return FinishReason.BudgetExceeded;
  return maxStepsReached ? FinishReason.MaxSteps : FinishReason.Error;
}

export function finishTurn(
  threadId: string | null,
  accounting: TurnAccounting | undefined,
  outcome:
    | { interrupt: Interrupt }
    | { text: string; structured?: { data: unknown } }
    | { errorCode: AgentErrorCode; maxStepsReached?: boolean; denial?: Response },
): RunResult {
  const { usage, trace = [], budget } = accounting ?? {};
  const balance = budget && {
    limitTokens: budget.limitTokens,
    usedTokens: budget.usedTokens,
    remainingTokens: budget.remainingTokens,
  };
  const details = {
    runId: crypto.randomUUID(),
    threadId,
    trace,
    usage: publicUsage(usage),
    ...(balance && { budget: balance }),
  };
  if ('errorCode' in outcome) {
    const { errorCode, denial } = outcome;
    const finishReason = failureReason(errorCode, outcome.maxStepsReached);
    return {
      ...details,
      finishReason,
      errorCode,
      text: errorMessage(errorCode),
      toResponse: () => (denial ? denial.clone() : agentError(errorCode)),
    };
  }
  const meta = {
    threadId,
    usage: { totalTokens: details.usage.totalTokens },
    ...(balance && { budget: balance }),
  };
  const headers: Record<string, string> = { 'Cache-Control': 'no-store' };
  if (threadId !== null) headers['X-Thread-Id'] = threadId;
  if ('interrupt' in outcome) {
    if (threadId === null) throw new TypeError('Approval requires a thread');
    const interrupt = Object.freeze(outcome.interrupt);
    return {
      ...details,
      threadId,
      finishReason: 'interrupted',
      text: interrupt.summary,
      interrupt,
      toResponse: () =>
        projectedResponse(
          {
            data: { text: interrupt.summary },
            meta: { ...meta, interrupt },
          },
          headers,
        ),
    };
  }
  const { text, structured } = outcome;
  return {
    ...details,
    text,
    ...(structured && { output: structured.data }),
    finishReason: FinishReason.Completed,
    toResponse(options?: { serialize: (output: unknown) => unknown }) {
      if (structured) {
        if (typeof options?.serialize !== 'function') throw new TypeError('Select public output with serialize');
        return projectedResponse({ data: options.serialize(structured.data), meta }, headers);
      }
      return projectedResponse({ data: { text, finishReason: FinishReason.Completed }, meta }, headers);
    },
  };
}
