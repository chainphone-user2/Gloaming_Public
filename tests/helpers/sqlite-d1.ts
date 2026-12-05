import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import type {D1Database, D1PreparedStatement, D1Result} from '../../functions/api/sync/_lib/types';

export interface SqliteD1Options {
  /** Optional fault hook called before each statement inside batch(); throw to simulate D1 mid-batch failure */
  onBeforeBatchStatement?: (index: number, sql: string) => void;
  /** Enforce Cloudflare D1's real 2,000,000-byte maximum row/string limit (default true) */
  enforceD1RowLimit?: boolean;
}

const D1_MAX_ROW_BYTES = 2_000_000;

/**
 * Real SQLite-backed D1Database implementation using Node's built-in `node:sqlite`.
 * Executes migrations verbatim and wraps `batch()` in a real SQLite transaction (`BEGIN ... COMMIT/ROLLBACK`).
 */
export class SqliteD1Database implements D1Database {
  readonly sqlite: DatabaseSync;
  batchCount = 0;
  private readonly options: SqliteD1Options;

  constructor(
    migrationFiles: string[] = ['migrations/0001_init.sql'],
    options: SqliteD1Options = {}
  ) {
    this.sqlite = new DatabaseSync(':memory:');
    this.options = options;
    for (const relPath of migrationFiles) {
      const fullPath = join(process.cwd(), relPath);
      const sql = readFileSync(fullPath, 'utf8');
      this.sqlite.exec(sql);
    }
  }

  close(): void {
    this.sqlite.close();
  }

  private checkD1RowLimit(params: unknown[]): void {
    if (this.options.enforceD1RowLimit === false) return;
    let totalBytes = 0;
    for (const p of params) {
      if (typeof p === 'string') {
        totalBytes += Buffer.byteLength(p, 'utf8');
      } else if (p instanceof Uint8Array) {
        totalBytes += p.byteLength;
      }
    }
    if (totalBytes > D1_MAX_ROW_BYTES) {
      throw new Error(`D1_ERROR: string or blob too big (${totalBytes} bytes > ${D1_MAX_ROW_BYTES} byte D1 row limit)`);
    }
  }

  private runStatement(sql: string, params: unknown[]): D1Result<any> {
    this.checkD1RowLimit(params);
    const trimmed = sql.trim();
    const stmt = this.sqlite.prepare(trimmed);
    const upper = trimmed.toUpperCase();
    if (upper.startsWith('SELECT') || upper.startsWith('PRAGMA')) {
      const rows = stmt.all(...(params as any[]));
      return {
        results: rows.map(r => ({...r})),
        success: true,
        meta: {changes: 0},
      };
    }
    const info = stmt.run(...(params as any[]));
    return {
      results: [],
      success: true,
      meta: {
        changes: Number(info.changes ?? 0),
        last_row_id: Number(info.lastInsertRowid ?? 0),
      },
    };
  }

  prepare(query: string): D1PreparedStatement {
    const db = this;
    let boundParams: unknown[] = [];

    const prepared: D1PreparedStatement & {_sql: string; _getParams: () => unknown[]} = {
      _sql: query,
      _getParams: () => boundParams,
      bind(...values: unknown[]) {
        boundParams = values;
        return prepared;
      },
      async first<T = Record<string, unknown>>(column?: string): Promise<T | null> {
        const res = db.runStatement(query, boundParams);
        const row = res.results[0];
        if (!row) return null;
        return (column ? row[column] : row) as T;
      },
      async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        return db.runStatement(query, boundParams) as D1Result<T>;
      },
      async run(): Promise<D1Result> {
        return db.runStatement(query, boundParams);
      },
    };
    return prepared;
  }

  async batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    this.batchCount++;
    const results: D1Result<T>[] = [];
    this.sqlite.exec('BEGIN IMMEDIATE');
    try {
      for (let i = 0; i < statements.length; i++) {
        const s = statements[i] as D1PreparedStatement & {_sql: string; _getParams: () => unknown[]};
        this.options.onBeforeBatchStatement?.(i, s._sql);
        results.push(this.runStatement(s._sql, s._getParams()) as D1Result<T>);
      }
      this.sqlite.exec('COMMIT');
      return results;
    } catch (err) {
      try {
        this.sqlite.exec('ROLLBACK');
      } catch {
        // Ignore if already rolled back
      }
      throw err;
    }
  }
}
