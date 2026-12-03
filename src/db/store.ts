import { AsyncLocalStorage } from "node:async_hooks";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { Pool, PoolClient, QueryResult } from "pg";

export interface QueryResultRow {
  [column: string]: unknown;
}

export interface QueryResultLike<Row extends QueryResultRow = QueryResultRow> {
  rows: Row[];
  rowCount: number;
}

export interface StoreConnection {
  query<Row extends QueryResultRow = QueryResultRow>(
    sql: string,
    params?: unknown[]
  ): Promise<QueryResultLike<Row>>;
}

export interface Store extends StoreConnection {
  transaction<T>(work: (connection: StoreConnection) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export class PostgresStore implements Store {
  private readonly transactionContext = new AsyncLocalStorage<PoolClient>();

  constructor(private readonly pool: Pool) {}

  async query<Row extends QueryResultRow = QueryResultRow>(
    sql: string,
    params: unknown[] = []
  ): Promise<QueryResultLike<Row>> {
    const client = this.transactionContext.getStore();
    const result = await (client
      ? client.query<Row>(postgresPlaceholders(sql), params)
      : this.pool.query<Row>(postgresPlaceholders(sql), params));
    return { rows: result.rows, rowCount: result.rowCount ?? result.rows.length };
  }

  async transaction<T>(work: (connection: StoreConnection) => Promise<T>): Promise<T> {
    const parent = this.transactionContext.getStore();
    if (parent) return work(this.connectionFor(parent));
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await this.transactionContext.run(client, () => work(this));
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  private connectionFor(client: PoolClient): StoreConnection {
    return {
      query: async <Row extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []) =>
        client.query<Row>(postgresPlaceholders(sql), params).then((result) => ({
          rows: result.rows,
          rowCount: result.rowCount ?? result.rows.length
        }))
    };
  }
}

export class SqliteStore implements Store {
  constructor(private readonly db: DatabaseSync) {}

  async query<Row extends QueryResultRow = QueryResultRow>(
    sql: string,
    params: unknown[] = []
  ): Promise<QueryResultLike<Row>> {
    const statement = this.db.prepare(sql);
    if (/^\s*(SELECT|PRAGMA|WITH)\b/i.test(sql)) {
      const rows = statement.all(...toSqliteParams(params)) as Row[];
      return { rows, rowCount: rows.length };
    }
    const result = statement.run(...toSqliteParams(params));
    return { rows: [], rowCount: Number(result.changes) };
  }

  async transaction<T>(work: (connection: StoreConnection) => Promise<T>): Promise<T> {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = await work(this);
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  async close(): Promise<void> {
    this.db.close();
  }
}

function postgresPlaceholders(sql: string): string {
  let index = 0;
  return sql.replace(/\?/g, () => `$${++index}`);
}

function toSqliteParams(params: unknown[]): SQLInputValue[] {
  return params.map((value) => {
    if (typeof value === "boolean") return value ? 1 : 0;
    if (value === null || typeof value === "string" || typeof value === "number" ||
      typeof value === "bigint" || ArrayBuffer.isView(value)) return value as SQLInputValue;
    throw new TypeError(`Unsupported SQLite parameter type: ${typeof value}`);
  });
}
