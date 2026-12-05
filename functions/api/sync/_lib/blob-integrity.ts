import type {D1Database} from './types';

// Alias b must refer to sync_blobs. A manifest alone is not evidence that a
// multipart payload survived a partially completed GC run.
export const COMPLETE_BLOB_SQL = `(LENGTH(b.ciphertext) > 0 OR
  (b.chunk_count > 0 AND (SELECT COUNT(*) FROM sync_blob_chunks c
    WHERE c.hash = b.hash AND c.chunk_index >= 0 AND c.chunk_index < b.chunk_count) = b.chunk_count))`;

export const INCOMPLETE_CHUNK_GRACE_MS = 24 * 3600 * 1000;

export function isMissingChunkTable(err: unknown): boolean {
  return /no such table:\s*sync_blob_chunks/i.test(err instanceof Error ? err.message : String(err));
}

/** Old installations can serve upgraded Functions before applying migrations. */
export async function ensureChunkUploadTracking(db: D1Database): Promise<void> {
  await db.prepare(`CREATE TABLE IF NOT EXISTS sync_blob_chunks (
    hash TEXT NOT NULL, chunk_index INTEGER NOT NULL, ciphertext TEXT NOT NULL,
    PRIMARY KEY (hash, chunk_index))`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS sync_blob_uploads (
    hash TEXT PRIMARY KEY, updated_at TEXT NOT NULL)`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS sync_blob_upload_layouts (
    hash TEXT PRIMARY KEY, chunk_count INTEGER NOT NULL)`).run();
}
