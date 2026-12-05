import {authenticateDevice, formatD1ErrorResponse, jsonResponse, parseJsonBody} from './_lib/auth';
import type {D1Database, PagesContext} from './_lib/types';
import {ensureChunkUploadTracking, INCOMPLETE_CHUNK_GRACE_MS} from './_lib/blob-integrity';

const DEFAULT_MEDIA_GRACE_MS = 24 * 3600 * 1000;
const SQL_IN_CHUNK = 40; // Well below D1's 100 bound-parameter limit
const MAX_COMPACT_ITEMS = 20;
const MAX_ITEM_CIPHERTEXT_CHARS = 1_500_000;

type GcActionRequest =
  | {
      action: 'pruneIncompleteChunks';
      batchSize?: number;
    }
  | {
      action: 'pruneRecordBlobs';
      baseRev: number;
      hashes: string[];
    }
  | {
      action: 'pruneOrphanBlobs';
      baseRev: number;
      keepHashes?: string[];
      mediaGraceMs?: number;
      batchSize?: number;
    }
  | {
      action: 'compactItems';
      allowPointerInline?: boolean;
      items?: Array<{entityId: string; revision: string; ciphertext: string; expectedCiphertext?: string}>;
    }
  | {
      action: 'vacuum';
    };

function clampBatchSize(raw: unknown, fallback = 20): number {
  const num = Number(raw);
  if (!Number.isInteger(num)) return fallback;
  return Math.max(1, Math.min(50, num));
}

function isMissingBlobChunksTable(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /no such table:\s*sync_blob_chunks/i.test(msg);
}

async function fetchRemainingChunkHashes(db: D1Database, hashes: string[]): Promise<Set<string>> {
  const remaining = new Set<string>();
  for (let i = 0; i < hashes.length; i += SQL_IN_CHUNK) {
    const slice = hashes.slice(i, i + SQL_IN_CHUNK);
    const placeholders = slice.map(() => '?').join(', ');
    try {
      const res = await db
        .prepare(`SELECT DISTINCT hash FROM sync_blob_chunks WHERE hash IN (${placeholders})`)
        .bind(...slice)
        .all<{hash: string}>();
      for (const row of res.results ?? []) {
        if (typeof row.hash === 'string') remaining.add(row.hash.toLowerCase());
      }
    } catch (err) {
      if (isMissingBlobChunksTable(err)) return remaining;
      throw err;
    }
  }
  return remaining;
}

async function cleanEmptyUploadLeases(db: D1Database, hashes: string[]): Promise<void> {
  if (!hashes.length) return;
  try {
    await db.batch([...new Set(hashes)].map(hash => db.prepare(`DELETE FROM sync_blob_uploads WHERE hash = ?
      AND NOT EXISTS (SELECT 1 FROM sync_blobs b WHERE b.hash = sync_blob_uploads.hash)
      AND NOT EXISTS (SELECT 1 FROM sync_blob_chunks c WHERE c.hash = sync_blob_uploads.hash)`).bind(hash)));
    await db.batch([...new Set(hashes)].map(hash => db.prepare(`DELETE FROM sync_blob_upload_layouts WHERE hash = ?
      AND NOT EXISTS (SELECT 1 FROM sync_blobs b WHERE b.hash = sync_blob_upload_layouts.hash)
      AND NOT EXISTS (SELECT 1 FROM sync_blob_chunks c WHERE c.hash = sync_blob_upload_layouts.hash)`).bind(hash)));
  } catch (err) {
    if (!/no such table:\s*(?:sync_blob_uploads|sync_blob_upload_layouts|sync_blob_chunks)/i.test(err instanceof Error ? err.message : String(err))) throw err;
  }
}

export async function onRequestPost(context: PagesContext): Promise<Response> {
  const auth = await authenticateDevice(context.env.SYNC_DB, context.request);
  if (auth instanceof Response) return auth;

  const body = await parseJsonBody<GcActionRequest>(context.request);
  if (body instanceof Response) return body;

  const db = context.env.SYNC_DB;

  try {
    if (body.action === 'pruneRecordBlobs') {
      if (!Number.isInteger(body.baseRev) || body.baseRev < 0 || !Array.isArray(body.hashes) ||
          body.hashes.length > 20 || body.hashes.some(h => typeof h !== 'string' || !/^[a-f0-9]{64}$/.test(h))) {
        return jsonResponse({error: '无效的大记录回收参数。'}, 400);
      }
      if (body.hashes.length === 0) return jsonResponse({deletedBlobs: 0});
      // Same lazy upgrade as PUT/incomplete-GC, including legacy databases that
      // have inline manifests but no multipart table yet.
      await ensureChunkUploadTracking(db);
      // Caller decrypts a complete reference snapshot. Recheck its revision IN every
      // DELETE, not just before the transaction, so an intervening push cancels deletion.
      const results = await db.batch(body.hashes.flatMap(hash => [
        db.prepare(`DELETE FROM sync_blob_chunks WHERE hash = ?
          AND (SELECT current_rev FROM sync_meta WHERE id = 1) = ?
          AND EXISTS (SELECT 1 FROM sync_blobs WHERE hash = ? AND mime_type = 'application/x-workbench-record')`)
          .bind(hash, body.baseRev, hash),
        db.prepare(`DELETE FROM sync_blobs WHERE hash = ? AND mime_type = 'application/x-workbench-record'
          AND (SELECT current_rev FROM sync_meta WHERE id = 1) = ?`).bind(hash, body.baseRev),
      ]));
      // Tracking rows are derived upload leases; remove only truly empty hashes.
      await cleanEmptyUploadLeases(db, body.hashes);
      return jsonResponse({deletedBlobs: results.filter((_, i) => i % 2 === 1)
        .reduce((sum, r) => sum + Number(r.meta?.changes ?? 0), 0)});
    }

    if (body.action === 'pruneIncompleteChunks') {
      await ensureChunkUploadTracking(db);
      const cutoff = new Date(Date.now() - INCOMPLETE_CHUNK_GRACE_MS).toISOString();
      const batchSize = clampBatchSize(body.batchSize, 20);
      let rows: Array<{hash: string; chunk_index: number; len: number}> = [];
      try {
        const res = await db
          .prepare(
            `SELECT hash, chunk_index, LENGTH(ciphertext) AS len
             FROM sync_blob_chunks
             WHERE hash NOT IN (SELECT hash FROM sync_blobs)
               AND NOT EXISTS (SELECT 1 FROM sync_blob_uploads u
                 WHERE u.hash = sync_blob_chunks.hash AND u.updated_at > ?)
             LIMIT ?`
          )
          .bind(cutoff, batchSize + 1)
          .all<{hash: string; chunk_index: number; len: number}>();
        rows = res.results ?? [];
      } catch (err) {
        if (isMissingBlobChunksTable(err)) {
          return jsonResponse({deletedChunks: 0, freedBytes: 0, hasMore: false});
        }
        throw err;
      }

      const hasMore = rows.length > batchSize;
      const target = rows.slice(0, batchSize);
      let deletedChunks = 0;
      let freedBytes = 0;
      if (target.length > 0) {
        const results = await db.batch(
          target.map(r =>
            db
              .prepare(`DELETE FROM sync_blob_chunks WHERE hash = ? AND chunk_index = ?
                AND NOT EXISTS (SELECT 1 FROM sync_blobs WHERE hash = sync_blob_chunks.hash)
                AND NOT EXISTS (SELECT 1 FROM sync_blob_uploads u WHERE u.hash = sync_blob_chunks.hash AND u.updated_at > ?)`)
              .bind(r.hash, Number(r.chunk_index), cutoff)
          )
        );
        results.forEach((result, i) => {
          const changes = Number(result.meta?.changes ?? 0);
          deletedChunks += changes;
          freedBytes += changes * Number(target[i].len ?? 0);
        });
        await cleanEmptyUploadLeases(db, target.map(row => row.hash));
      }
      return jsonResponse({deletedChunks, freedBytes, hasMore});
    }

    if (body.action === 'pruneOrphanBlobs') {
      if (typeof body.baseRev !== 'number' || !Number.isInteger(body.baseRev) || body.baseRev < 0) {
        return jsonResponse({error: 'baseRev 必须为非负整数。', code: 'INVALID_BASE_REV'}, 400);
      }
      const metaRow = await db.prepare('SELECT current_rev FROM sync_meta WHERE id = 1').first<{current_rev: number}>();
      const currentRev = Number(metaRow?.current_rev ?? 0);
      if (currentRev !== body.baseRev) {
        return jsonResponse(
          {
            error: `云端版本已推进到 ${currentRev}（本地基准 ${body.baseRev}），请先拉取最新状态后再清理。`,
            code: 'BASE_REV_CONFLICT',
            currentRev,
          },
          409
        );
      }

      const keepSet = new Set(
        (Array.isArray(body.keepHashes) ? body.keepHashes : [])
          .filter((h): h is string => typeof h === 'string')
          .map(h => h.trim().toLowerCase())
          .filter(Boolean)
      );
      const mediaGraceMs =
        typeof body.mediaGraceMs === 'number' && Number.isFinite(body.mediaGraceMs) && body.mediaGraceMs >= 0
          ? body.mediaGraceMs
          : DEFAULT_MEDIA_GRACE_MS;
      const batchSize = clampBatchSize(body.batchSize, 20);
      const cutoffMs = Date.now() - mediaGraceMs;

      const blobsRes = await db
        .prepare('SELECT hash, mime_type, created_at, LENGTH(ciphertext) AS legacy_len FROM sync_blobs')
        .all<{hash: string; mime_type: string; created_at: string; legacy_len: number}>();

      const candidates = (blobsRes.results ?? []).filter(row => {
        const hash = String(row.hash ?? '').toLowerCase();
        if (!hash || keepSet.has(hash)) return false;
        if (row.mime_type === 'application/x-workbench-record') return true;
        const createdMs = Date.parse(row.created_at ?? '');
        return !Number.isFinite(createdMs) || createdMs <= cutoffMs;
      });

      if (candidates.length === 0) {
        return jsonResponse({deletedChunks: 0, deletedBlobs: 0, freedBytes: 0, hasMore: false});
      }

      const candidateHashes = candidates.map(c => c.hash);
      const chunkTargets: Array<{hash: string; chunk_index: number; len: number}> = [];
      let moreChunksExist = false;

      for (let i = 0; i < candidateHashes.length && chunkTargets.length <= batchSize; i += SQL_IN_CHUNK) {
        const slice = candidateHashes.slice(i, i + SQL_IN_CHUNK);
        const placeholders = slice.map(() => '?').join(', ');
        const need = batchSize + 1 - chunkTargets.length;
        try {
          const chunkRes = await db
            .prepare(
              `SELECT hash, chunk_index, LENGTH(ciphertext) AS len
               FROM sync_blob_chunks
               WHERE hash IN (${placeholders})
               LIMIT ?`
            )
            .bind(...slice, need)
            .all<{hash: string; chunk_index: number; len: number}>();
          for (const row of chunkRes.results ?? []) {
            if (chunkTargets.length < batchSize) {
              chunkTargets.push(row);
            } else {
              moreChunksExist = true;
              break;
            }
          }
        } catch (err) {
          if (!isMissingBlobChunksTable(err)) throw err;
        }
      }

      let freedBytes = 0;
      let deletedChunks = 0;
      let deletedBlobs = 0;
      if (chunkTargets.length > 0) {
        const results = await db.batch(
          chunkTargets.map(r =>
            db
              .prepare('DELETE FROM sync_blob_chunks WHERE hash = ? AND chunk_index = ? AND (SELECT current_rev FROM sync_meta WHERE id = 1) = ?')
              .bind(r.hash, Number(r.chunk_index), body.baseRev)
          )
        );
        results.forEach((result, i) => {
          const changes = Number(result.meta?.changes ?? 0);
          deletedChunks += changes;
          freedBytes += changes * Number(chunkTargets[i].len ?? 0);
        });
      }

      const stillHasChunks = await fetchRemainingChunkHashes(db, candidateHashes);
      const readyToDeleteBlobs = candidates.filter(c => !stillHasChunks.has(c.hash.toLowerCase()));
      const blobsToDelete = readyToDeleteBlobs.slice(0, batchSize);
      if (blobsToDelete.length > 0) {
        const results = await db.batch(
          blobsToDelete.map(b => db.prepare('DELETE FROM sync_blobs WHERE hash = ? AND (SELECT current_rev FROM sync_meta WHERE id = 1) = ?').bind(b.hash, body.baseRev))
        );
        results.forEach((result, i) => {
          const changes = Number(result.meta?.changes ?? 0);
          deletedBlobs += changes;
          freedBytes += changes * Number(blobsToDelete[i].legacy_len ?? 0);
        });
        await cleanEmptyUploadLeases(db, blobsToDelete.map(row => row.hash));
      }

      const hasMore =
        moreChunksExist ||
        stillHasChunks.size > 0 ||
        readyToDeleteBlobs.length > blobsToDelete.length;

      return jsonResponse({
        deletedChunks,
        deletedBlobs,
        freedBytes,
        hasMore,
      });
    }

    if (body.action === 'compactItems') {
      const items = Array.isArray(body.items) ? body.items : [];
      if (items.length > MAX_COMPACT_ITEMS) {
        return jsonResponse({error: `单次瘦身最多 ${MAX_COMPACT_ITEMS} 条记录。`, code: 'BATCH_TOO_LARGE'}, 400);
      }
      if (items.length === 0) {
        return jsonResponse({compacted: 0, freedBytes: 0});
      }
      for (const item of items) {
        if (
          !item ||
          typeof item.entityId !== 'string' ||
          !item.entityId ||
          typeof item.revision !== 'string' ||
          !item.revision ||
          typeof item.ciphertext !== 'string' ||
          !item.ciphertext.startsWith('v1:') ||
          item.ciphertext.length > (body.allowPointerInline ? 700_000 : MAX_ITEM_CIPHERTEXT_CHARS) ||
          (body.allowPointerInline && (typeof item.expectedCiphertext !== 'string' || item.expectedCiphertext.length > 1024))
        ) {
          return jsonResponse({error: '云端瘦身记录格式无效。', code: 'INVALID_ITEM'}, 400);
        }
      }

      const entityIds = items.map(i => i.entityId);
      const placeholders = entityIds.map(() => '?').join(', ');
      const statements = [
        db
          .prepare(
            `SELECT entity_id, revision, LENGTH(ciphertext) AS old_len
             FROM sync_items
             WHERE entity_id IN (${placeholders})`
          )
          .bind(...entityIds),
        ...items.map(item =>
          db
            .prepare(
              `UPDATE sync_items
               SET ciphertext = ?
               WHERE entity_id = ?
                 AND revision = ?
                 AND ${body.allowPointerInline
                   ? 'LENGTH(ciphertext) <= 1024 AND ciphertext = ?'
                   : 'LENGTH(ciphertext) > LENGTH(?)'}`
            )
            .bind(item.ciphertext, item.entityId, item.revision, body.allowPointerInline ? item.expectedCiphertext : item.ciphertext)
        ),
      ];

      const batchResults = await db.batch(statements);
      const beforeRows = (batchResults[0]?.results ?? []) as Array<{
        entity_id: string;
        revision: string;
        old_len: number;
      }>;
      const oldLenByKey = new Map(beforeRows.map(r => [`${r.entity_id}:${r.revision}`, Number(r.old_len ?? 0)]));

      let compacted = 0;
      let freedBytes = 0;
      const compactedEntityIds: string[] = [];
      for (let i = 0; i < items.length; i++) {
        const res = batchResults[i + 1];
        if (res && Number(res.meta?.changes ?? 0) > 0) {
          compacted++;
          compactedEntityIds.push(items[i].entityId);
          const oldLen = oldLenByKey.get(`${items[i].entityId}:${items[i].revision}`) ?? 0;
          freedBytes += oldLen - items[i].ciphertext.length;
        }
      }
      return jsonResponse({compacted, freedBytes, compactedEntityIds});
    }

    if (body.action === 'vacuum') {
      try {
        await db.prepare('VACUUM').run();
        return jsonResponse({ok: true, vacuumed: true});
      } catch (err) {
        try {
          await db.prepare('PRAGMA incremental_vacuum').run();
          return jsonResponse({ok: true, vacuumed: true, note: 'incremental_vacuum'});
        } catch {
          const note = err instanceof Error ? err.message.slice(0, 120) : String(err).slice(0, 120);
          return jsonResponse({ok: true, vacuumed: false, note});
        }
      }
    }

    return jsonResponse({error: '不支持的清理操作类型。', code: 'INVALID_ACTION'}, 400);
  } catch (err) {
    return formatD1ErrorResponse(err, '云端存储清理失败');
  }
}
