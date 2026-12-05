-- Per-hash lease for in-flight uploads. Idempotent with lazy schema upgrade.
CREATE TABLE IF NOT EXISTS sync_blob_uploads (
  hash TEXT PRIMARY KEY,
  updated_at TEXT NOT NULL
);
-- Prevent two adaptive upload layouts for the same hash from mixing chunks.
CREATE TABLE IF NOT EXISTS sync_blob_upload_layouts (
  hash TEXT PRIMARY KEY,
  chunk_count INTEGER NOT NULL
);
