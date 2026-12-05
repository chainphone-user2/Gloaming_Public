-- V3.0 M4: Cloudflare D1 schema for end-to-end encrypted cloud sync
-- Apply locally:  npx wrangler d1 migrations apply narrative-workbench-sync --local
-- Apply remotely: npx wrangler d1 migrations apply narrative-workbench-sync --remote

-- 1. Global monotonic revision counter + E2EE salt/canary (server never sees plaintext or key)
CREATE TABLE IF NOT EXISTS sync_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  current_rev INTEGER NOT NULL DEFAULT 0,
  e2ee_salt TEXT,
  e2ee_check TEXT,
  updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO sync_meta (id, current_rev, updated_at)
VALUES (1, 0, '1970-01-01T00:00:00.000Z');

-- 2. Single-record / single-message granularity encrypted items
CREATE TABLE IF NOT EXISTS sync_items (
  entity_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  rev INTEGER NOT NULL,
  revision TEXT NOT NULL,
  parent_revision TEXT,
  deleted INTEGER NOT NULL DEFAULT 0,
  ciphertext TEXT NOT NULL,
  device_id TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sync_items_rev ON sync_items(rev);
CREATE INDEX IF NOT EXISTS idx_sync_items_kind ON sync_items(kind);

-- 3. Encrypted binary blobs (avatars, theme backgrounds) deduplicated by plaintext sha256.
-- Stored as <= 512 KiB plaintext chunks in sync_blob_chunks so every D1 row stays well below
-- Cloudflare D1's 2,000,000-byte row limit even for 5 MiB+ avatars.
CREATE TABLE IF NOT EXISTS sync_blobs (
  hash TEXT PRIMARY KEY,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  chunk_count INTEGER NOT NULL DEFAULT 1,
  ciphertext TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_blob_chunks (
  hash TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  ciphertext TEXT NOT NULL,
  PRIMARY KEY (hash, chunk_index)
);

-- 4. Paired devices with revocable hashed tokens (X-Device-Token is never stored in plaintext)
CREATE TABLE IF NOT EXISTS devices (
  device_id TEXT PRIMARY KEY,
  device_name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_devices_token_hash ON devices(token_hash);
