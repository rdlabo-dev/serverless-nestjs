import { amount } from './decimal.js';
import type { Sample } from './sample.js';
import type { UsageStatus } from '../providers/contract.js';

export interface UsageRecord {
  readonly id: string;
  readonly runId: string;
  readonly source: string;
  readonly metric: string;
  readonly quantity: number | null;
  readonly unit: string;
  readonly status: UsageStatus;
  readonly cost?: {
    readonly currency: 'USD';
    readonly amount: string;
    readonly status: 'reported' | 'estimated';
  };
}

// Each attempt owns one sequence. Reading a snapshot never issues new IDs.
export class Meter {
  private readonly records: UsageRecord[] = [];
  runId: string;
  constructor(
    private readonly attemptId: string,
    private readonly recorded?: (entry: UsageRecord) => void,
  ) {
    this.runId = attemptId;
  }

  private append(entry: Omit<UsageRecord, 'id' | 'runId'>) {
    const id = this.attemptId + '/' + (this.records.length + 1);
    const record = Object.freeze({ ...entry, runId: this.runId, id });
    this.records.push(record);
    this.recorded?.(record);
  }

  model(sample: Sample, exact?: string) {
    const status = sample.usageStatus ?? 'reported';
    this.append({
      source: sample.model ?? 'model',
      metric: 'model.' + sample.stage,
      quantity:
        status === 'unknown' && !sample.tokens && sample.inputTokens !== 0 && sample.outputTokens !== 0
          ? null
          : sample.tokens,
      unit: 'token',
      status,
      ...(sample.cost !== undefined && {
        cost: Object.freeze({
          amount: exact ?? amount([[sample.cost, 1]]),
          currency: 'USD' as const,
          status: sample.costStatus === 'estimated' ? ('estimated' as const) : ('reported' as const),
        }),
      }),
    });
  }

  tool(name: string) {
    this.append({ source: name, metric: 'tool.dispatch', quantity: 1, unit: 'call', status: 'reported' });
  }

  include(record: UsageRecord) {
    this.records.push(record);
  }

  snapshot() {
    return Object.freeze(this.records.slice());
  }
}
