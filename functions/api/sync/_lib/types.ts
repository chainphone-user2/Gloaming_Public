/**
 * Minimal Cloudflare Pages Functions + D1 type definitions.
 * Kept dependency-free so both Cloudflare runtime and Node unit tests can import handlers directly.
 */

export interface D1ResultMeta {
  changes: number;
  last_row_id?: number;
  duration?: number;
}

export interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta: D1ResultMeta;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(column?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
}

export interface CloudSyncEnv {
  SYNC_DB: D1Database;
  MASTER_SYNC_KEY?: string;
  /** Comma-separated allowed cross-origin origins, e.g. "http://localhost:8790,http://127.0.0.1:8790" */
  ALLOWED_ORIGINS?: string;
}

export interface PagesContext<P extends Record<string, string> = Record<string, string>> {
  request: Request;
  env: CloudSyncEnv;
  params: P;
  next?: () => Promise<Response>;
}
