import {authenticateDevice, jsonResponse, parseJsonBody} from './_lib/auth';
import type {PagesContext} from './_lib/types';
import {COMPLETE_BLOB_SQL, isMissingChunkTable} from './_lib/blob-integrity';

export interface PushItemInput {
  entityId: string;
  kind: string;
  revision: string;
  parentRevision: string | null;
  deleted: boolean;
  ciphertext: string;
}

export interface PushRequest {
  baseRev?: number;
  e2eeInit?: {
    e2eeSalt?: string;
    e2eeCheck?: string;
  };
  items?: PushItemInput[];
  requiredBlobHashes?: string[];
}

const MAX_BATCH_ITEMS = 500;
// Keep individual encrypted item comfortably below Cloudflare D1's 2,000,000-byte row limit
// (media assets belong in chunked sync_blobs, never inline in sync_items).
export const MAX_ITEM_CIPHERTEXT_CHARS = 1_500_000;

export async function onRequestPost(context: PagesContext): Promise<Response> {
  const auth = await authenticateDevice(context.env.SYNC_DB, context.request);
  if (auth instanceof Response) return auth;

  const body = await parseJsonBody<PushRequest>(context.request);
  if (body instanceof Response) return body;

  if (typeof body.baseRev !== 'number' || !Number.isInteger(body.baseRev) || body.baseRev < 0) {
    return jsonResponse({error: 'baseRev 必须为非负整数。', code: 'INVALID_BASE_REV'}, 400);
  }

  const items = Array.isArray(body.items) ? body.items : [];
  if (items.length > MAX_BATCH_ITEMS) {
    return jsonResponse({error: `单次推送最多 ${MAX_BATCH_ITEMS} 条记录，请分批推送。`, code: 'BATCH_TOO_LARGE'}, 400);
  }

  const seenEntityIds = new Set<string>();
  for (const item of items) {
    if (
      !item ||
      typeof item.entityId !== 'string' ||
      !item.entityId ||
      typeof item.kind !== 'string' ||
      !item.kind ||
      typeof item.revision !== 'string' ||
      !item.revision ||
      (item.parentRevision !== null && typeof item.parentRevision !== 'string') ||
      typeof item.deleted !== 'boolean' ||
      typeof item.ciphertext !== 'string' ||
      !item.ciphertext.startsWith('v1:')
    ) {
      return jsonResponse({error: '推送记录格式无效或未端到端加密。', code: 'INVALID_ITEM'}, 400);
    }
    if (item.ciphertext.length > MAX_ITEM_CIPHERTEXT_CHARS) {
      return jsonResponse(
        {
          error: `推送记录超出单条容量上限（${item.kind}/${item.entityId.slice(0, 8)}，约 ${Math.ceil(item.ciphertext.length / 1024)} KB > 1464 KB）。`,
          code: 'INVALID_ITEM',
        },
        400
      );
    }
    if (seenEntityIds.has(item.entityId)) {
      return jsonResponse({error: `单次推送包含重复实体 ID：${item.entityId}`, code: 'DUPLICATE_ENTITY_ID'}, 400);
    }
    seenEntityIds.add(item.entityId);
  }

  if (body.requiredBlobHashes !== undefined && (!Array.isArray(body.requiredBlobHashes) ||
      body.requiredBlobHashes.length > 40 || body.requiredBlobHashes.some(hash => typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)))) {
    return jsonResponse({error: 'requiredBlobHashes 参数无效或超过单批上限。', code: 'INVALID_REQUIRED_BLOBS'}, 400);
  }
  const requiredHashes = [...new Set(body.requiredBlobHashes ?? [])];
  const placeholders = requiredHashes.map(() => '?').join(', ');
  let readyBlobSql = COMPLETE_BLOB_SQL;
  if (requiredHashes.length) {
    try {
      await context.env.SYNC_DB.prepare('SELECT 1 FROM sync_blob_chunks LIMIT 1').first();
    } catch (err) {
      if (!isMissingChunkTable(err)) throw err;
      // Legacy inline blobs remain valid; multipart manifests without a chunk
      // table must fail the SAME atomic guard rather than produce HTTP 500.
      readyBlobSql = 'LENGTH(b.ciphertext) > 0';
    }
  }
  const blobGuardSql = requiredHashes.length
    ? ` AND (SELECT COUNT(*) FROM sync_blobs b WHERE b.hash IN (${placeholders}) AND ${readyBlobSql}) = ?`
    : '';
  const blobGuardBinds = requiredHashes.length ? [...requiredHashes, requiredHashes.length] : [];

  const initSalt = typeof body.e2eeInit?.e2eeSalt === 'string' && body.e2eeInit.e2eeSalt.trim()
    ? body.e2eeInit.e2eeSalt.trim()
    : null;
  const initCheck = typeof body.e2eeInit?.e2eeCheck === 'string' && body.e2eeInit.e2eeCheck.startsWith('v1:')
    ? body.e2eeInit.e2eeCheck
    : null;

  if ((initSalt && !initCheck) || (!initSalt && initCheck)) {
    return jsonResponse({error: 'e2eeInit 必须同时提供 e2eeSalt 和 e2eeCheck。', code: 'INVALID_E2EE_INIT'}, 400);
  }

  const now = new Date().toISOString();
  const baseRev = body.baseRev;
  const nextRev = baseRev + items.length;
  const itemCount = items.length;

  // Build ONE atomic D1 batch transaction:
  // 1) Every sync_items upsert is guarded by the EXACT same CAS predicate on sync_meta
  //    (current_rev = baseRev AND e2ee_salt compatibility). If CAS fails, SELECT returns 0 rows
  //    so zero item rows are inserted or updated.
  // 2) sync_meta is updated LAST in the same transaction with the identical CAS predicate.
  //    Because D1 executes batch() inside a single SQLite transaction, no concurrent Pull can ever
  //    observe an incremented current_rev before all sync_items are durably committed.
  const statements = items.map((item, idx) =>
    context.env.SYNC_DB.prepare(
      `INSERT INTO sync_items (entity_id, kind, rev, revision, parent_revision, deleted, ciphertext, device_id, updated_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
       FROM sync_meta
       WHERE id = 1
         AND current_rev = ?
         AND (
           (? IS NULL AND e2ee_salt IS NOT NULL)
           OR (? IS NOT NULL AND (e2ee_salt IS NULL OR e2ee_salt = ?))
         )${blobGuardSql}
       ON CONFLICT(entity_id) DO UPDATE SET
         kind = excluded.kind,
         rev = excluded.rev,
         revision = excluded.revision,
         parent_revision = excluded.parent_revision,
         deleted = excluded.deleted,
         ciphertext = excluded.ciphertext,
         device_id = excluded.device_id,
         updated_at = excluded.updated_at`
    ).bind(
      item.entityId,
      item.kind,
      baseRev + idx + 1,
      item.revision,
      item.parentRevision,
      item.deleted ? 1 : 0,
      item.ciphertext,
      auth.deviceId,
      now,
      baseRev,
      initSalt,
      initSalt,
      initSalt,
      ...blobGuardBinds
    )
  );

  // Final statement: CAS update on sync_meta.
  // For zero-item vault init (itemCount === 0 && initSalt !== null), require e2ee_salt IS NULL
  // so two concurrent initializers cannot silently overwrite each other.
  statements.push(
    context.env.SYNC_DB.prepare(
      `UPDATE sync_meta
       SET current_rev = ?,
           e2ee_salt = COALESCE(e2ee_salt, ?),
           e2ee_check = COALESCE(e2ee_check, ?),
           updated_at = ?
       WHERE id = 1
         AND current_rev = ?
         AND (
           (? IS NULL AND (? = 0 OR e2ee_salt IS NOT NULL))
           OR (? IS NOT NULL AND (
             (? = 0 AND e2ee_salt IS NULL)
             OR (? > 0 AND (e2ee_salt IS NULL OR e2ee_salt = ?))
           ))
         )${blobGuardSql}`
    ).bind(
      nextRev,
      initSalt,
      initCheck,
      now,
      baseRev,
      initSalt,
      itemCount,
      initSalt,
      itemCount,
      itemCount,
      initSalt,
      ...blobGuardBinds
    )
  );

  // Also read back sync_meta in the same batch so we get the exact post-transaction state atomically.
  statements.push(
    context.env.SYNC_DB.prepare('SELECT current_rev, e2ee_salt, e2ee_check FROM sync_meta WHERE id = 1')
  );
  if (requiredHashes.length) {
    statements.push(context.env.SYNC_DB.prepare(
      `SELECT COUNT(*) AS cnt FROM sync_blobs b WHERE b.hash IN (${placeholders}) AND ${readyBlobSql}`
    ).bind(...requiredHashes));
  }

  const batchResults = await context.env.SYNC_DB.batch(statements);
  const casResult = batchResults[items.length];
  const metaResult = batchResults[items.length + 1];
  const latestMeta = (metaResult?.results?.[0] ?? null) as
    | {current_rev: number; e2ee_salt: string | null; e2ee_check: string | null}
    | null;
  const latestRev = Number(latestMeta?.current_rev ?? 0);

  if (!casResult || casResult.meta.changes !== 1) {
    if (latestRev !== baseRev) {
      return jsonResponse(
        {
          error: `云端版本已推进到 ${latestRev}（本地基准 ${baseRev}），请先拉取合并后再推送。`,
          code: 'BASE_REV_CONFLICT',
          currentRev: latestRev,
        },
        409
      );
    }
    if (requiredHashes.length && Number(batchResults[items.length + 2]?.results?.[0]?.cnt ?? 0) !== requiredHashes.length) {
      return jsonResponse({error: '引用的大记录分块缺失或不完整，将重传后重试。', code: 'REQUIRED_BLOB_MISSING', currentRev: latestRev}, 409);
    }
    if (initSalt && latestMeta?.e2ee_salt) {
      return jsonResponse(
        {
          error: '云端已初始化端到端加密参数，不能覆盖。',
          code: 'E2EE_ALREADY_INITIALIZED',
          currentRev: latestRev,
        },
        409
      );
    }
    if (!latestMeta?.e2ee_salt && !initSalt && itemCount > 0) {
      return jsonResponse(
        {
          error: '首次向云端写入数据必须同时初始化 E2EE 盐值与校验值。',
          code: 'E2EE_NOT_INITIALIZED',
        },
        400
      );
    }
    return jsonResponse(
      {
        error: '检测到并发推送冲突，请先拉取最新变更后再重试。',
        code: 'BASE_REV_CONFLICT',
        currentRev: latestRev,
      },
      409
    );
  }

  return jsonResponse({
    currentRev: latestRev,
    accepted: itemCount,
    e2eeSalt: latestMeta?.e2ee_salt ?? initSalt,
    e2eeCheck: latestMeta?.e2ee_check ?? initCheck,
  });
}
