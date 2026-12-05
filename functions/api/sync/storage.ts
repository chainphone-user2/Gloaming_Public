import {authenticateDevice, formatD1ErrorResponse, jsonResponse} from './_lib/auth';
import type {PagesContext} from './_lib/types';

export const D1_FREE_DB_LIMIT_BYTES = 500 * 1024 * 1024;

export async function onRequestGet(context: PagesContext): Promise<Response> {
  const auth = await authenticateDevice(context.env.SYNC_DB, context.request);
  if (auth instanceof Response) return auth;

  const url = new URL(context.request.url);
  const mode = url.searchParams.get('mode') ?? 'summary';

  try {
    if (mode === 'pointers') {
      const rawAfter = Number(url.searchParams.get('afterRev') ?? '0');
      const rawLimit = Number(url.searchParams.get('limit') ?? '200');
      const afterRev = Number.isInteger(rawAfter) && rawAfter >= 0 ? rawAfter : 0;
      const limit = Number.isInteger(rawLimit) ? Math.max(1, Math.min(500, rawLimit)) : 200;

      const [metaRes, rowsRes] = await context.env.SYNC_DB.batch([
        context.env.SYNC_DB.prepare('SELECT current_rev FROM sync_meta WHERE id = 1'),
        context.env.SYNC_DB.prepare(
          `SELECT entity_id, rev, revision, kind, deleted, ciphertext
           FROM sync_items
           WHERE rev > ?
             AND rev <= (SELECT current_rev FROM sync_meta WHERE id = 1)
             AND LENGTH(ciphertext) <= 1024
           ORDER BY rev ASC
           LIMIT ?`
        ).bind(afterRev, limit + 1),
      ]);

      const currentRev = Number((metaRes?.results?.[0] as {current_rev?: number} | undefined)?.current_rev ?? 0);
      const rawRows = (rowsRes?.results ?? []) as Array<{entity_id: string; rev: number; revision: string; kind: string; deleted: number; ciphertext: string}>;
      const hasMore = rawRows.length > limit;
      const selected = rawRows.slice(0, limit);
      const items = selected.map(row => ({
        entityId: row.entity_id,
        rev: Number(row.rev),
        revision: row.revision,
        kind: row.kind,
        deleted: Boolean(row.deleted),
        ciphertext: row.ciphertext,
      }));
      const nextAfterRev = hasMore ? items[items.length - 1].rev : Math.max(afterRev, currentRev);
      return jsonResponse({currentRev, items, hasMore, nextAfterRev});
    }

    if (mode === 'recordBlobs') {
      try {
        const result = await context.env.SYNC_DB.prepare(
        `SELECT b.hash, b.size_bytes AS sizeBytes, COUNT(c.chunk_index) AS chunkCount,
                COALESCE(SUM(LENGTH(c.ciphertext)), 0) + LENGTH(b.ciphertext) AS chunkBytes
         FROM sync_blobs b LEFT JOIN sync_blob_chunks c ON c.hash = b.hash
         WHERE b.mime_type = 'application/x-workbench-record' GROUP BY b.hash`
      ).all();
        return jsonResponse({items: result.results});
      } catch (err) {
        if (!/no such table:\s*sync_blob_chunks/i.test(err instanceof Error ? err.message : String(err))) throw err;
        const result = await context.env.SYNC_DB.prepare(`SELECT hash, size_bytes AS sizeBytes,
          0 AS chunkCount, LENGTH(ciphertext) AS chunkBytes FROM sync_blobs
          WHERE mime_type = 'application/x-workbench-record'`).all();
        return jsonResponse({items: result.results});
      }
    }

    if (mode === 'bloated') {
      const rawMinBytes = Number(url.searchParams.get('minBytes') ?? '50000');
      const rawLimit = Number(url.searchParams.get('limit') ?? '500');
      const minBytes = Number.isInteger(rawMinBytes) && rawMinBytes >= 1 ? rawMinBytes : 50_000;
      const limit = Number.isInteger(rawLimit) ? Math.max(1, Math.min(1000, rawLimit)) : 500;

      const [metaRes, rowsRes] = await context.env.SYNC_DB.batch([
        context.env.SYNC_DB.prepare('SELECT current_rev FROM sync_meta WHERE id = 1'),
        context.env.SYNC_DB.prepare(
          `SELECT entity_id, kind, revision, deleted, LENGTH(ciphertext) AS ciphertext_bytes
           FROM sync_items
           WHERE LENGTH(ciphertext) >= ?
           ORDER BY LENGTH(ciphertext) DESC
           LIMIT ?`
        ).bind(minBytes, limit),
      ]);

      const currentRev = Number((metaRes?.results?.[0] as {current_rev?: number} | undefined)?.current_rev ?? 0);
      const rows = (rowsRes?.results ?? []) as Array<{
        entity_id: string;
        kind: string;
        revision: string;
        deleted: number;
        ciphertext_bytes: number;
      }>;
      return jsonResponse({
        currentRev,
        items: rows.map(r => ({
          entityId: r.entity_id,
          kind: r.kind,
          revision: r.revision,
          deleted: Boolean(r.deleted),
          ciphertextBytes: Number(r.ciphertext_bytes ?? 0),
        })),
      });
    }

    const [metaRes, itemsRes, blobsRes, devicesRes] = await context.env.SYNC_DB.batch([
      context.env.SYNC_DB.prepare('SELECT current_rev FROM sync_meta WHERE id = 1'),
      context.env.SYNC_DB.prepare(
        `SELECT
           COUNT(*) AS cnt,
           COALESCE(SUM(CASE WHEN deleted = 1 THEN 1 ELSE 0 END), 0) AS del_cnt,
           COALESCE(SUM(LENGTH(ciphertext)), 0) AS bytes,
           COALESCE(SUM(CASE WHEN LENGTH(ciphertext) >= 50000 THEN 1 ELSE 0 END), 0) AS bloated_cnt
         FROM sync_items`
      ),
      context.env.SYNC_DB.prepare(
        `SELECT
           COUNT(*) AS cnt,
           COALESCE(SUM(CASE WHEN mime_type = 'application/x-workbench-record' THEN 1 ELSE 0 END), 0) AS rec_cnt,
           COALESCE(SUM(size_bytes), 0) AS size_bytes,
           COALESCE(SUM(LENGTH(ciphertext)), 0) AS legacy_bytes
         FROM sync_blobs`
      ),
      context.env.SYNC_DB.prepare('SELECT COUNT(*) AS cnt FROM devices WHERE revoked_at IS NULL'),
    ]);

    const currentRev = Number((metaRes?.results?.[0] as {current_rev?: number} | undefined)?.current_rev ?? 0);
    const itemsRow = (itemsRes?.results?.[0] ?? {}) as {
      cnt?: number;
      del_cnt?: number;
      bytes?: number;
      bloated_cnt?: number;
    };
    const blobsRow = (blobsRes?.results?.[0] ?? {}) as {
      cnt?: number;
      rec_cnt?: number;
      size_bytes?: number;
      legacy_bytes?: number;
    };
    const devicesRow = (devicesRes?.results?.[0] ?? {}) as {cnt?: number};

    let chunks = {count: 0, ciphertextBytes: 0, orphanCount: 0, orphanBytes: 0,
      recordChunkCount: 0, recordChunkBytes: 0, mediaChunkCount: 0, mediaChunkBytes: 0};
    try {
      const chunkRow = await context.env.SYNC_DB.prepare(
        `SELECT
           COUNT(*) AS cnt,
           COALESCE(SUM(CASE WHEN b.mime_type = 'application/x-workbench-record' THEN 1 ELSE 0 END), 0) AS record_cnt,
           COALESCE(SUM(CASE WHEN b.mime_type = 'application/x-workbench-record' THEN LENGTH(c.ciphertext) ELSE 0 END), 0) AS record_bytes,
           COALESCE(SUM(CASE WHEN b.hash IS NOT NULL AND b.mime_type != 'application/x-workbench-record' THEN 1 ELSE 0 END), 0) AS media_cnt,
           COALESCE(SUM(CASE WHEN b.hash IS NOT NULL AND b.mime_type != 'application/x-workbench-record' THEN LENGTH(c.ciphertext) ELSE 0 END), 0) AS media_bytes,
           COALESCE(SUM(LENGTH(c.ciphertext)), 0) AS bytes,
           COALESCE(SUM(CASE WHEN b.hash IS NULL THEN 1 ELSE 0 END), 0) AS orphan_cnt,
           COALESCE(SUM(CASE WHEN b.hash IS NULL THEN LENGTH(c.ciphertext) ELSE 0 END), 0) AS orphan_bytes
         FROM sync_blob_chunks c
         LEFT JOIN sync_blobs b ON b.hash = c.hash`
      ).first<{cnt: number; bytes: number; orphan_cnt: number; orphan_bytes: number;
        record_cnt: number; record_bytes: number; media_cnt: number; media_bytes: number}>();
      chunks = {
        count: Number(chunkRow?.cnt ?? 0),
        ciphertextBytes: Number(chunkRow?.bytes ?? 0),
        orphanCount: Number(chunkRow?.orphan_cnt ?? 0),
        orphanBytes: Number(chunkRow?.orphan_bytes ?? 0),
        recordChunkCount: Number(chunkRow?.record_cnt ?? 0),
        recordChunkBytes: Number(chunkRow?.record_bytes ?? 0),
        mediaChunkCount: Number(chunkRow?.media_cnt ?? 0),
        mediaChunkBytes: Number(chunkRow?.media_bytes ?? 0),
      };
    } catch {
      // sync_blob_chunks may not exist on unmigrated DBs yet
    }

    const itemsCount = Number(itemsRow.cnt ?? 0);
    const itemsDeletedCount = Number(itemsRow.del_cnt ?? 0);
    const itemsBytes = Number(itemsRow.bytes ?? 0);
    const itemsBloatedCount = Number(itemsRow.bloated_cnt ?? 0);
    const blobsCount = Number(blobsRow.cnt ?? 0);
    const recordBlobCount = Number(blobsRow.rec_cnt ?? 0);
    const mediaBlobCount = Math.max(0, blobsCount - recordBlobCount);
    const totalSizeBytes = Number(blobsRow.size_bytes ?? 0);
    const legacyInlineBytes = Number(blobsRow.legacy_bytes ?? 0);

    return jsonResponse({
      currentRev,
      items: {
        count: itemsCount,
        deletedCount: itemsDeletedCount,
        ciphertextBytes: itemsBytes,
        bloatedCount: itemsBloatedCount,
      },
      blobs: {
        count: blobsCount,
        recordBlobCount,
        mediaBlobCount,
        totalSizeBytes,
        legacyInlineBytes,
      },
      chunks,
      devices: {
        count: Number(devicesRow.cnt ?? 0),
      },
      estimatedTotalBytes: itemsBytes + legacyInlineBytes + chunks.ciphertextBytes,
      dbSizeLimitBytes: D1_FREE_DB_LIMIT_BYTES,
    });
  } catch (err) {
    return formatD1ErrorResponse(err, '读取云端存储统计失败');
  }
}
