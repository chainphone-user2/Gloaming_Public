import {authenticateDevice, formatD1ErrorResponse, jsonResponse, parseJsonBody} from '../_lib/auth';
import type {D1Database, PagesContext} from '../_lib/types';
import {COMPLETE_BLOB_SQL, ensureChunkUploadTracking} from '../_lib/blob-integrity';

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
// Each plaintext chunk is <= 512 KiB -> encrypted + Base64 <= ~700 KB, safely under D1's 2,000,000-byte row limit.
export const MAX_BLOB_CHUNK_CIPHERTEXT_CHARS = 1_000_000;
export const MAX_BLOB_CHUNKS = 192; // Supports adaptive 64-512 KiB chunks up to 24 MiB
export const MAX_BLOB_TOTAL_BYTES = 24 * 1024 * 1024;

interface PutBlobRequest {
  mimeType?: string;
  sizeBytes?: number;
  ciphertext?: string;
  chunkIndex?: number;
  chunkCount?: number;
}

function validateHash(params: {hash?: string}): string | Response {
  const hash = (params.hash ?? '').trim().toLowerCase();
  if (!SHA256_HEX_RE.test(hash)) {
    return jsonResponse({error: '无效的图片哈希。', code: 'INVALID_BLOB_HASH'}, 400);
  }
  return hash;
}

function isMissingBlobChunksTableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /no such table:\s*sync_blob_chunks/i.test(msg);
}

async function ensureBlobChunksTable(db: D1Database): Promise<void> {
  await ensureChunkUploadTracking(db);
}

export async function onRequestHead(context: PagesContext<{hash: string}>): Promise<Response> {
  const auth = await authenticateDevice(context.env.SYNC_DB, context.request);
  if (auth instanceof Response) return auth;

  const hash = validateHash(context.params);
  if (hash instanceof Response) return hash;

  try {
    let row: {hash: string; chunk_count?: number} | null = null;
    try {
      row = await context.env.SYNC_DB.prepare(`SELECT b.hash, b.chunk_count FROM sync_blobs b WHERE b.hash = ? AND ${COMPLETE_BLOB_SQL}`)
        .bind(hash)
        .first<{hash: string; chunk_count: number}>();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/no such (?:column:\s*(?:b\.)?chunk_count|table:\s*sync_blob_chunks)/i.test(msg)) {
        row = await context.env.SYNC_DB.prepare('SELECT hash FROM sync_blobs WHERE hash = ? AND LENGTH(ciphertext) > 0')
          .bind(hash)
          .first<{hash: string}>();
      } else {
        throw err;
      }
    }

    return new Response(null, {
      status: row ? 200 : 404,
      headers: {
        'Cache-Control': 'no-store',
        ...(row ? {'X-Blob-Chunks': String(row.chunk_count ?? 1)} : {}),
      },
    });
  } catch (err) {
    return formatD1ErrorResponse(err, '检查云端资源状态失败');
  }
}

export async function onRequestGet(context: PagesContext<{hash: string}>): Promise<Response> {
  const auth = await authenticateDevice(context.env.SYNC_DB, context.request);
  if (auth instanceof Response) return auth;

  const hash = validateHash(context.params);
  if (hash instanceof Response) return hash;

  const url = new URL(context.request.url);
  const chunkParam = url.searchParams.get('chunk');

  if (chunkParam !== null) {
    const chunkIndex = Number(chunkParam);
    if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= MAX_BLOB_CHUNKS) {
      return jsonResponse({error: '无效的分块序号。', code: 'INVALID_CHUNK_INDEX'}, 400);
    }
    const queryChunk = () =>
      context.env.SYNC_DB.prepare(
        'SELECT chunk_index, ciphertext FROM sync_blob_chunks WHERE hash = ? AND chunk_index = ?'
      )
        .bind(hash, chunkIndex)
        .first<{chunk_index: number; ciphertext: string}>();

    try {
      let chunkRow: {chunk_index: number; ciphertext: string} | null;
      try {
        chunkRow = await queryChunk();
      } catch (err) {
        if (!isMissingBlobChunksTableError(err)) throw err;
        await ensureBlobChunksTable(context.env.SYNC_DB);
        chunkRow = await queryChunk();
      }
      if (!chunkRow) {
        return jsonResponse({error: '云端未找到该图片分块。', code: 'BLOB_CHUNK_NOT_FOUND'}, 404);
      }
      return jsonResponse({
        hash,
        chunkIndex: Number(chunkRow.chunk_index),
        ciphertext: chunkRow.ciphertext,
      });
    } catch (err) {
      return formatD1ErrorResponse(err, '读取云端分块失败');
    }
  }

  try {
    const row = await context.env.SYNC_DB.prepare(
      'SELECT hash, mime_type, size_bytes, chunk_count, ciphertext, created_at FROM sync_blobs WHERE hash = ?'
    )
      .bind(hash)
      .first<{
        hash: string;
        mime_type: string;
        size_bytes: number;
        chunk_count: number;
        ciphertext: string;
        created_at: string;
      }>();

    if (!row) {
      return jsonResponse({error: '云端未找到该图片资源。', code: 'BLOB_NOT_FOUND'}, 404);
    }

    return jsonResponse({
      hash: row.hash,
      mimeType: row.mime_type,
      sizeBytes: Number(row.size_bytes),
      chunkCount: Number(row.chunk_count ?? 1),
      ciphertext: row.ciphertext || undefined,
      createdAt: row.created_at,
    });
  } catch (err) {
    return formatD1ErrorResponse(err, '读取云端资源元数据失败');
  }
}

export async function onRequestPut(context: PagesContext<{hash: string}>): Promise<Response> {
  const auth = await authenticateDevice(context.env.SYNC_DB, context.request);
  if (auth instanceof Response) return auth;

  const hash = validateHash(context.params);
  if (hash instanceof Response) return hash;

  const body = await parseJsonBody<PutBlobRequest>(context.request);
  if (body instanceof Response) return body;

  const mimeType = typeof body.mimeType === 'string' && body.mimeType.trim()
    ? body.mimeType.trim().slice(0, 64)
    : 'application/octet-stream';
  const sizeBytes = typeof body.sizeBytes === 'number' && Number.isInteger(body.sizeBytes) && body.sizeBytes > 0
    ? body.sizeBytes
    : 0;
  const ciphertext = typeof body.ciphertext === 'string' ? body.ciphertext : '';
  const chunkCount = body.chunkCount === undefined ? 1 : Number(body.chunkCount);
  const chunkIndex = body.chunkIndex === undefined ? 0 : Number(body.chunkIndex);

  if (!sizeBytes || sizeBytes > MAX_BLOB_TOTAL_BYTES) {
    return jsonResponse({error: '图片总大小无效或超过 24 MiB 上限。', code: 'INVALID_BLOB_SIZE'}, 400);
  }
  if (!Number.isInteger(chunkCount) || chunkCount < 1 || chunkCount > MAX_BLOB_CHUNKS) {
    return jsonResponse({error: '图片分块总数无效。', code: 'INVALID_CHUNK_COUNT'}, 400);
  }
  if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= chunkCount) {
    return jsonResponse({error: '图片分块序号无效。', code: 'INVALID_CHUNK_INDEX'}, 400);
  }
  if (!ciphertext.startsWith('v1:')) {
    return jsonResponse({error: '加密图片数据格式无效。', code: 'INVALID_BLOB'}, 400);
  }
  if (ciphertext.length > MAX_BLOB_CHUNK_CIPHERTEXT_CHARS) {
    return jsonResponse(
      {error: `单个图片分块密文超过安全上限（${MAX_BLOB_CHUNK_CIPHERTEXT_CHARS} 字符），请使用分块上传。`, code: 'CHUNK_TOO_LARGE'},
      400
    );
  }

  const now = new Date().toISOString();

  const executePut = async (): Promise<Response> => {
    // If this blob manifest is already published/complete, short-circuit idempotently without mutating chunks
    const existingManifest = await context.env.SYNC_DB.prepare(
      `SELECT b.chunk_count FROM sync_blobs b WHERE b.hash = ? AND ${COMPLETE_BLOB_SQL}`
    )
      .bind(hash)
      .first<{chunk_count: number}>();
    if (existingManifest) {
      return jsonResponse({
        hash,
        chunkIndex,
        chunkCount: Number(existingManifest.chunk_count ?? chunkCount),
        storedChunks: Number(existingManifest.chunk_count ?? chunkCount),
        completed: true,
        stored: true,
        deduplicated: true,
      });
    }
    // A previous GC may have removed only part of a published payload. HEAD
    // now returns 404 for it; discard its incomplete manifest so PUT can repair.
    // Recheck integrity inside the DELETE in case another uploader finished.
    const repairStmt = context.env.SYNC_DB.prepare(`DELETE FROM sync_blobs WHERE hash = ?
      AND NOT EXISTS (SELECT 1 FROM sync_blobs b WHERE b.hash = sync_blobs.hash AND ${COMPLETE_BLOB_SQL})`).bind(hash);

    // When restarting from chunk 0, clear stale chunks from any earlier attempt (which may have used a different chunkCount/AAD).
    const cleanupStmt = context.env.SYNC_DB.prepare(`DELETE FROM sync_blob_chunks WHERE hash = ?
      AND (${chunkIndex === 0 ? 'chunk_index != 0' : 'chunk_index < 0 OR chunk_index >= ?'}
        OR NOT EXISTS (SELECT 1 FROM sync_blob_upload_layouts l
          WHERE l.hash = sync_blob_chunks.hash AND l.chunk_count = ?))
      AND NOT EXISTS (SELECT 1 FROM sync_blobs b WHERE b.hash = sync_blob_chunks.hash AND ${COMPLETE_BLOB_SQL})`)
      .bind(hash, ...(chunkIndex === 0 ? [] : [chunkCount]), chunkCount);

    // Combine cleanup, chunk upsert, and exact coverage count into one atomic D1 batch
    const batchResults = await context.env.SYNC_DB.batch([
      repairStmt,
      context.env.SYNC_DB.prepare(`INSERT INTO sync_blob_uploads (hash, updated_at) VALUES (?, ?)
        ON CONFLICT(hash) DO UPDATE SET updated_at = excluded.updated_at`).bind(hash, now),
      cleanupStmt,
      context.env.SYNC_DB.prepare(
        `INSERT INTO sync_blob_chunks (hash, chunk_index, ciphertext)
         SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM sync_blobs b WHERE b.hash = ? AND ${COMPLETE_BLOB_SQL})
         ON CONFLICT(hash, chunk_index) DO UPDATE SET
           ciphertext = excluded.ciphertext`
      ).bind(hash, chunkIndex, ciphertext, hash),
      context.env.SYNC_DB.prepare(`INSERT INTO sync_blob_upload_layouts (hash, chunk_count)
        SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM sync_blobs b WHERE b.hash = ? AND ${COMPLETE_BLOB_SQL})
        ON CONFLICT(hash) DO UPDATE SET chunk_count = excluded.chunk_count`).bind(hash, chunkCount, hash),
      context.env.SYNC_DB.prepare(`INSERT OR IGNORE INTO sync_blobs (hash, mime_type, size_bytes, chunk_count, ciphertext, created_at)
        SELECT ?, ?, ?, ?, '', ?
        WHERE (SELECT COUNT(*) FROM sync_blob_chunks WHERE hash = ? AND chunk_index >= 0 AND chunk_index < ?) = ?`)
        .bind(hash, mimeType, sizeBytes, chunkCount, now, hash, chunkCount, chunkCount),
      context.env.SYNC_DB.prepare(
        'SELECT COUNT(*) AS cnt FROM sync_blob_chunks WHERE hash = ? AND chunk_index >= 0 AND chunk_index < ?'
      ).bind(hash, chunkCount),
      context.env.SYNC_DB.prepare(`SELECT b.chunk_count FROM sync_blobs b WHERE b.hash = ? AND ${COMPLETE_BLOB_SQL}`).bind(hash),
    ]);

    const countRow = (batchResults[6]?.results?.[0] ?? null) as {cnt: number} | null;
    const published = batchResults[7]?.results?.[0] as {chunk_count: number} | undefined;
    const completed = Boolean(published);
    const storedChunks = Number(published?.chunk_count ?? countRow?.cnt ?? 0);
    const deduplicated = completed && Number(batchResults[3]?.meta?.changes ?? 0) === 0;

    return jsonResponse({
      hash,
      chunkIndex,
      chunkCount: Number(published?.chunk_count ?? chunkCount),
      storedChunks,
      completed,
      stored: true,
      deduplicated,
    });
  };

  try {
    try {
      return await executePut();
    } catch (err) {
      if (!/no such table:\s*(?:sync_blob_chunks|sync_blob_uploads|sync_blob_upload_layouts)/i.test(err instanceof Error ? err.message : String(err))) throw err;
      await ensureBlobChunksTable(context.env.SYNC_DB);
      return await executePut();
    }
  } catch (err) {
    return formatD1ErrorResponse(err, '写入云端大记录分块失败');
  }
}
