import { optionalPrice, reportedCost } from '../../usage/cost.js';

export interface GatewayBinding {
  gateway?(id: string): { getLog(id: string): Promise<{ id: string; cost?: number }> };
}

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

// Wrangler and Workers can return a Response from a different JS realm.
function isGatewayResponse(value: unknown): value is Response {
  return (
    record(value) &&
    typeof value.ok === 'boolean' &&
    typeof value.json === 'function' &&
    record(value.headers) &&
    typeof value.headers.get === 'function'
  );
}

export interface GatewayUsage {
  options: { returnRawResponse?: boolean };
  read(raw: unknown, stream?: boolean): Promise<unknown>;
  cost(value: unknown): Promise<number | undefined>;
}

// One instance per inference. A shared binding's last log ID can belong
// to a concurrent request, so only use the ID on this response.
/** Read the response and resolve its cost from provider metadata or the matching gateway log. */
export function gatewayUsage(ai: GatewayBinding, gatewayId: string, deadline = Infinity): GatewayUsage {
  let logId: string | null = null;
  return {
    options: typeof ai.gateway === 'function' ? { returnRawResponse: true } : {},
    async read(raw: unknown, stream = false) {
      if (!isGatewayResponse(raw)) return raw;
      if (!raw.ok) {
        const body: unknown = await raw.json().catch(() => undefined);
        const error = record(body) ? body.error : undefined;
        throw Object.assign(new Error('Workers AI request failed'), {
          status: raw.status,
          usage: record(body) ? body.usage : undefined,
          error,
          responseHeaders: { 'retry-after': raw.headers.get('retry-after') },
        });
      }
      logId = raw.headers.get('cf-aig-log-id');
      if (stream && !raw.headers.get('content-type')?.includes('application/json')) return raw.body;
      const body: unknown = await raw.json();
      if (record(body) && body.success === false) throw new Error('Workers AI request failed');
      return record(body) && 'result' in body ? body.result : body;
    },
    async cost(value: unknown) {
      const amount = reportedCost(value);
      const timeout = Math.min(150, deadline - Date.now());
      if (amount !== undefined || !logId || !ai.gateway || timeout <= 0) return amount;
      const id = logId;
      const log = await optionalPrice(() => ai.gateway!(gatewayId).getLog(id), timeout);
      return log?.id === id ? reportedCost(log.cost) : undefined;
    },
  };
}
