import type { WorkspaceStore, WorkspaceRecord } from './approvals.js';

type MysqlResult = readonly [readonly unknown[] | { affectedRows: number }, readonly unknown[] | undefined];
type Execute<Q> = (statement: Q) => Promise<MysqlResult>;

/** Pass a parameterizing SQL tag, a trusted table identifier and a primary connection.
 * Execute returns the mysql2 result tuple.
 */
export interface MysqlWorkspaceOptions<Q, Table> {
  /** Build a parameterized query from a tagged template. */
  sql(parts: TemplateStringsArray, ...values: (Table | string | number)[]): Q;
  table: Table;
  /** Opt in to usage timestamps and a bounded reissue window for personal tokens. */
  tokenHistoryMs?: number;
  /** Run a statement on the primary connection and return the mysql2 result tuple. */
  execute: Execute<Q>;
  /** Execute the callback in a database transaction. */
  transaction<T>(work: (execute: Execute<Q>) => Promise<T>): Promise<T>;
}

function duplicate(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  if ('code' in error && error.code === 'ER_DUP_ENTRY') return true;
  return (
    'cause' in error && error.cause instanceof Error && 'code' in error.cause && error.cause.code === 'ER_DUP_ENTRY'
  );
}

function changed([result]: MysqlResult) {
  if (!result || typeof result !== 'object' || !('affectedRows' in result) || typeof result.affectedRows !== 'number')
    throw new TypeError('Expected a MySQL result header');
  return result.affectedRows === 1;
}
function decode([result]: MysqlResult): WorkspaceRecord[] {
  if (!Array.isArray(result)) throw new TypeError('Expected MySQL rows');
  return result.map(({ data, approved }) => {
    const record: WorkspaceRecord = typeof data === 'string' ? JSON.parse(data) : data;
    return 'approved' in record ? { ...record, approved: approved === true || approved === 1 } : record;
  });
}

/** MySQL 8 workspace records. Both record_key and id must be unique. */
export function createMysqlWorkspaceStore<Q, Table>({
  sql,
  table,
  tokenHistoryMs = 0,
  execute,
  transaction,
}: MysqlWorkspaceOptions<Q, Table>): WorkspaceStore {
  if (!Number.isSafeInteger(tokenHistoryMs) || tokenHistoryMs < 0) throw new TypeError('Invalid token history window');
  return {
    ...(tokenHistoryMs > 0 && {
      async recordTokenUse(id: string, at: number) {
        const key = 'token:' + id;
        await execute(
          sql`UPDATE ${table} SET data=JSON_SET(data,'$.lastUsedAt',${at})
              WHERE record_key=${key} AND expires_at>${at}
              AND COALESCE(JSON_EXTRACT(data,'$.lastUsedAt'),0)<${at}`,
        );
      },
    }),
    async get(key) {
      const rows = await execute(
        sql`SELECT data,approved FROM ${table} WHERE record_key=${key} AND expires_at>${Date.now()}`,
      );
      return decode(rows)[0];
    },
    async list(owner, includeExpiredTokens = false) {
      if (includeExpiredTokens && tokenHistoryMs > 0) {
        const now = Date.now();
        return decode(
          await execute(
            sql`SELECT data,approved FROM ${table} WHERE user_id=${owner} AND expires_at>${now - tokenHistoryMs}
            AND (expires_at>${now} OR (record_key LIKE 'token:%' AND JSON_EXTRACT(data,'$.parent') IS NULL))`,
          ),
        );
      }
      return decode(
        await execute(sql`SELECT data,approved FROM ${table} WHERE user_id=${owner} AND expires_at>${Date.now()}`),
      );
    },
    async insert(key, owner, data) {
      // A non-null index keeps expiry scans bounded. The JSON retains an explicit null lifetime.
      const expiry = data.expiresAt === null ? Number.MAX_SAFE_INTEGER : data.expiresAt;
      const payload = JSON.stringify(data);
      return transaction(async run => {
        const now = Date.now();
        // Lock cleanup rows consistently, then reclaim the requested key even beyond this batch.
        await run(
          tokenHistoryMs > 0
            ? sql`DELETE FROM ${table} WHERE expires_at<=${now}
                AND (expires_at<=${now - tokenHistoryMs} OR record_key NOT LIKE 'token:%' OR JSON_EXTRACT(data,'$.parent') IS NOT NULL)
                ORDER BY expires_at,record_key LIMIT 100`
            : sql`DELETE FROM ${table} WHERE expires_at<=${now} ORDER BY expires_at,record_key LIMIT 100`,
        );
        await run(sql`DELETE FROM ${table} WHERE record_key=${key} AND expires_at<=${now}`);
        try {
          return changed(
            await run(
              sql`INSERT INTO ${table} (record_key,id,user_id,expires_at,data) VALUES (${key},${data.id},${owner},${expiry},${payload})`,
            ),
          );
        } catch (error) {
          if (duplicate(error)) return false;
          throw error;
        }
      });
    },
    async approve(owner, id) {
      return changed(
        await execute(
          sql`UPDATE ${table} SET approved=1 WHERE user_id=${owner} AND id=${id} AND record_key LIKE 'action:%' AND approved=0 AND expires_at>${Date.now()}`,
        ),
      );
    },
    async decline(owner, id) {
      return changed(
        await execute(
          sql`DELETE FROM ${table} WHERE user_id=${owner} AND id=${id} AND record_key LIKE 'action:%' AND approved=0 AND expires_at>${Date.now()}`,
        ),
      );
    },
    async remove(owner, id) {
      return changed(
        await execute(sql`DELETE FROM ${table} WHERE user_id=${owner} AND id=${id} AND expires_at>${Date.now()}`),
      );
    },
  };
}
